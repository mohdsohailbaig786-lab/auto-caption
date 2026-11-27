// asr-worker.js - runs Whisper (transformers.js, vendored) off the main thread.
// Messages in:  {type:'load', model:'base'|'small'}
//               {type:'chunk', id, index, pcm}  (16 kHz mono Float32Array, 60 s each, transferred)
//               {type:'run', id, count, language} (process the chunks received for this id)
//               {type:'cancel'}
// Messages out: {type:'loading', file, progress} | {type:'ready', model} | {type:'error', id?, message}
//               {type:'progress', id, done, total} | {type:'done', id, words} | {type:'cancelled', id}
import { pipeline, env } from './vendor/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true;               // model files stay in the browser Cache API after first download
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;    // GitHub Pages has no cross-origin isolation, so no SharedArrayBuffer

const MODELS = {
  base: 'onnx-community/whisper-base',     // fast default (about 80 MB)
  small: 'onnx-community/whisper-small'    // better, about 250 MB
};
const WINDOW = 60;                          // seconds per chunk (cancel and progress granularity)
const SR = 16000;
let asr = null;
let asrName = null;
let cancelled = false;
const chunksById = new Map();

self.onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.type === 'load') {
      await load(m.model === 'small' ? 'small' : 'base');
    } else if (m.type === 'chunk') {
      if (!chunksById.has(m.id)) chunksById.set(m.id, []);
      chunksById.get(m.id)[m.index] = m.pcm;
    } else if (m.type === 'run') {
      await run(m);
    } else if (m.type === 'cancel') {
      cancelled = true;
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String((err && err.message) || err).slice(0, 200) });
  }
};

async function load(name) {
  if (asr && asrName === name) { self.postMessage({ type: 'ready', model: name }); return; }
  asr = null;
  asr = await pipeline('automatic-speech-recognition', MODELS[name], {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (p) => {
      if (p && p.status === 'progress') self.postMessage({ type: 'loading', file: p.file, progress: p.progress });
    }
  });
  asrName = name;
  self.postMessage({ type: 'ready', model: name });
}

async function run(m) {
  if (!asr) throw new Error('model not loaded');
  cancelled = false;
  const parts = chunksById.get(m.id) || [];
  const total = Math.max(1, m.count || parts.length);
  const words = [];
  try {
    for (let k = 0; k < total; k++) {
      if (cancelled) { self.postMessage({ type: 'cancelled', id: m.id }); return; }
      const slice = parts[k];
      if (!slice || !slice.length) { self.postMessage({ type: 'progress', id: m.id, done: k + 1, total }); continue; }
      const offset = k * WINDOW;
      const out = await asr(slice, {
        // Word timestamps need cross-attention outputs that this model export does not have,
        // so we ask for segment timestamps and spread each segment's time over its words by length.
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 5,
        language: m.language || 'urdu',
        task: 'transcribe'
      });
      parts[k] = null;                      // free the chunk as soon as it is used
      const chunks = (out && out.chunks) || [];
      for (const c of chunks) {
        const text = String(c.text || '').trim();
        const [s, e0] = c.timestamp || [];
        if (!text || s == null) continue;
        const e = e0 == null ? s + 0.5 * text.split(/\s+/).length : e0;
        words.push(...spreadSegment(text, offset + s, offset + Math.max(e, s + 0.1)));
      }
      self.postMessage({ type: 'progress', id: m.id, done: k + 1, total });
    }
    self.postMessage({ type: 'done', id: m.id, words });
  } finally {
    chunksById.delete(m.id);
  }
}

// Split one segment into words and give each word a share of the segment time, by character count.
function spreadSegment(text, start, end) {
  const parts = text.split(/\s+/).filter(Boolean);
  const total = parts.reduce((a, p) => a + p.length, 0) || 1;
  const span = end - start;
  const out = [];
  let acc = 0;
  for (const p of parts) {
    const s = start + span * (acc / total);
    acc += p.length;
    out.push({ text: p, start: s, end: start + span * (acc / total) });
  }
  return out;
}
