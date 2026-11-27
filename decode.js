// decode.js - audio file -> 16 kHz mono Float32Array, plus energy-based speech spans (VAD).
export const SR = 16000;
export const LARGE_FILE_MB = 200;
const CHUNK = 60 * SR;                       // mix down 60 s of output at a time, then yield to the page

const tick = () => new Promise((r) => setTimeout(r, 0));

// The browser decodes the compressed file once (at 16 kHz when it allows it). We then mix it down to mono
// chunk by chunk, so no second full-length stereo or 44.1 kHz copy is ever made.
export async function decodeFile(file, onProgress) {
  const bytes = await file.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  let ctx;
  try {
    ctx = new Ctx({ sampleRate: SR });
  } catch (_) {
    ctx = new Ctx();
  }
  let buf;
  try {
    buf = await ctx.decodeAudioData(bytes);
  } finally {
    if (ctx.close) ctx.close().catch(() => {});
  }
  const pcm = await toMono16k(buf, onProgress);
  return { pcm, duration: pcm.length / SR };
}

async function toMono16k(buf, onProgress) {
  const chans = buf.numberOfChannels;
  const rate = buf.sampleRate;
  const data = [];
  for (let c = 0; c < chans; c++) data.push(buf.getChannelData(c));  // references, no copy
  const outLen = Math.round(buf.length * SR / rate);
  const out = new Float32Array(outLen);
  for (let o = 0; o < outLen; o += CHUNK) {
    const e = Math.min(outLen, o + CHUNK);
    for (let i = o; i < e; i++) {
      // Position in the source buffer for output sample i (linear interpolation; no-op when rates match).
      const x = i * rate / SR;
      const i0 = Math.floor(x), f = x - i0;
      const i1 = Math.min(buf.length - 1, i0 + 1);
      let s = 0;
      for (let c = 0; c < chans; c++) {
        const d = data[c];
        s += d[i0] + (d[i1] - d[i0]) * f;
      }
      out[i] = s / chans;
    }
    if (onProgress) onProgress(e / outLen);
    await tick();
  }
  return out;
}

// Energy VAD: 20 ms RMS in dB, hysteresis between a noise floor and the speech peak.
// Returns [[startSec, endSec], ...]. Gaps under 0.3 s are merged, spans under 0.15 s dropped.
export function detectSpeech(pcm) {
  const FR = 320;                                  // 20 ms at 16 kHz
  const nf = Math.floor(pcm.length / FR);
  if (nf < 1) return [];
  const db = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    let s = 0;
    const o = f * FR;
    for (let i = 0; i < FR; i++) s += pcm[o + i] * pcm[o + i];
    db[f] = 10 * Math.log10(s / FR + 1e-10);
  }
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(nf * 0.2)];
  const peak = sorted[Math.floor(nf * 0.95)];
  const range = Math.max(1, peak - floor);
  const enter = floor + range * 0.18, exit = floor + range * 0.10;
  const spans = [];
  let on = false, s0 = 0;
  for (let f = 0; f < nf; f++) {
    if (!on && db[f] >= enter) { on = true; s0 = f; }
    else if (on && db[f] < exit) { on = false; spans.push([s0 * 0.02, f * 0.02]); }
  }
  if (on) spans.push([s0 * 0.02, nf * 0.02]);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp[0] - last[1] < 0.3) last[1] = sp[1];
    else merged.push(sp.slice());
  }
  return merged.filter(([a, b]) => b - a >= 0.15);
}
