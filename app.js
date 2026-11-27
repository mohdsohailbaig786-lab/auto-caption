// app.js - page wiring: file, timing (worker), lines editor, style sheets, preview and export.
import { decodeFile, detectSpeech, LARGE_FILE_MB } from './decode.js';
import { makeCaptions, checkCaptions, parseScript } from './align.js';
import { KINETIC } from './kinetic.js';
import { STYLES, drawCaptions, clearFrame, formatSrt, loadStandardFonts } from './captions.js';
import { exportVideo, srtBlob } from './export.js';

const $ = (id) => document.getElementById(id);
const SET_KEY = 'autocap-settings';
const COMBO_KEY = 'autocap-combo';
const SIZES = { '916': [720, 1280], '45': [720, 900], '11': [720, 720], '169': [1280, 720] };
const DEFAULTS = {
  style: 'greenbox', sizeK: 1, posY: 0.8, lafz: true, greenBorder: true, bgColor: '#fce9ee',
  lang: 'urdu', model: 'base', dual: false, kinIdx: '', reel: false, size: '916', script: ''
};

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key)) || null; } catch (_) { return null; }
}
let S = Object.assign({}, DEFAULTS, readJson(SET_KEY) || {});
let combo = readJson(COMBO_KEY);
let comboIdx = '14';

const st = {
  media: null,        // {el, url, isVideo, name}
  pcm: null, duration: 0, speech: [],
  captions: [], sel: -1,
  busy: false, exporting: false, exportAbort: null,
  worker: null, phase: '', pending: null, hooks: null, runId: 0,
  seekT: 0, dirty: true, lastClock: ''
};

const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const linesEl = $('lines');
const seekEl = $('seek');
const previewCard = $('previewCard');
const dock = $('dock');

// ---------- small helpers ----------
function el(tag, attrs = {}, kids = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'onclick') n.addEventListener('click', v);
    else if (k === 'onchange') n.addEventListener('change', v);
    else n.setAttribute(k, v);
  }
  for (const kd of [].concat(kids)) if (kd != null) n.append(kd);
  return n;
}
const round2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function fmtT(s) {
  const m = Math.floor(s / 60), r = s - m * 60;
  return m + ':' + r.toFixed(2).padStart(5, '0');
}
function fmtClock(s) {
  const t = Math.floor(s), m = Math.floor(t / 60), r = t % 60;
  return m + ':' + String(r).padStart(2, '0');
}
function setStatus(text) { $('status').textContent = text; }
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3800);
}
function setProgress(text, frac) {
  $('progressBox').hidden = false;
  $('progressText').textContent = text;
  $('progressFill').style.width = (frac == null ? 4 : Math.round(clamp(frac, 0, 1) * 100)) + '%';
}
function renderWarnings(list) {
  const ul = $('warnings');
  ul.replaceChildren(...list.map((w) => el('li', {}, [w])));
}
function saveSettings() {
  S.script = $('script').value;
  try { localStorage.setItem(SET_KEY, JSON.stringify(S)); } catch (_) {}
}
function changed() {
  saveSettings();
  st.dirty = true;
}

// ---------- frame size and drawing ----------
function setFrameSize() {
  const [w, h] = SIZES[S.size] || SIZES['916'];
  canvas.width = w;
  canvas.height = h;
  canvas.style.aspectRatio = w + ' / ' + h;
}

function drawOpts() {
  const kin = (S.kinIdx === '' || S.kinIdx == null) ? null : KINETIC.defaultKin(parseInt(S.kinIdx, 10), combo);
  return { style: S.style, sizeK: S.sizeK, posY: S.posY, lafz: S.lafz, dual: S.dual, kin, reel: S.reel, greenBorder: S.greenBorder };
}

function drawVideoCover(media, w, h) {
  const v = media.el;
  if (!v.videoWidth || v.readyState < 2) return;
  const s = Math.max(w / v.videoWidth, h / v.videoHeight);
  const dw = v.videoWidth * s, dh = v.videoHeight * s;
  ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function drawFrame(t, alpha) {
  const w = canvas.width, h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (alpha) {
    clearFrame(ctx, w, h);
  } else {
    ctx.fillStyle = S.bgColor;
    ctx.fillRect(0, 0, w, h);
    if (st.media && st.media.isVideo) drawVideoCover(st.media, w, h);
  }
  if (st.captions.length) drawCaptions(ctx, t, st.captions, drawOpts(), w, h);
}

function currentT() {
  if (!st.media) return 0;
  return st.media.el.paused ? st.seekT : st.media.el.currentTime;
}

let lastDraw = 0;
function tick(now) {
  requestAnimationFrame(tick);
  if (!st.media || st.exporting || previewCard.hidden) return;
  const playing = !st.media.el.paused;
  if (!playing && !st.dirty) return;
  if (playing && now - lastDraw < 33) return;   // about 30 fps, easier on a Redmi 8
  lastDraw = now;
  st.dirty = false;
  const t = currentT();
  drawFrame(t, false);
  if (!seekEl.dataset.drag) seekEl.value = String(Math.round(clamp(t / (st.duration || 1), 0, 1) * 1000));
  const clk = fmtClock(t) + ' / ' + fmtClock(st.duration);
  if (clk !== st.lastClock) { $('clock').textContent = clk; st.lastClock = clk; }
}

// ---------- audio graph (one AudioContext, created on a user tap) ----------
let actx = null;
function ensureAudio(media) {
  try {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      actx = new AC();
    }
    if (actx.state === 'suspended') actx.resume().catch(() => {});
    if (!media.__src) {
      media.__src = actx.createMediaElementSource(media);
      media.__dest = actx.createMediaStreamDestination();
      media.__src.connect(actx.destination);
      media.__src.connect(media.__dest);
    }
    return true;
  } catch (_) {
    return false;
  }
}
function audioTracksOf(media) {
  return media.__dest ? media.__dest.stream.getAudioTracks() : [];
}

// ---------- media loading ----------
function seekTo(t) {
  if (!st.media) return;
  const v = st.media.el;
  st.seekT = clamp(t, 0, st.duration);
  if (!v.paused) v.pause();
  v.currentTime = st.seekT;
  st.dirty = true;
}

async function loadFile(f) {
  const isVideo = (f.type || '').startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(f.name);
  if (st.media) {
    st.media.el.pause();
    URL.revokeObjectURL(st.media.url);
    st.media = null;
  }
  const url = URL.createObjectURL(f);
  const media = document.createElement(isVideo ? 'video' : 'audio');
  media.src = url;
  media.preload = 'auto';
  media.playsInline = true;
  media.setAttribute('playsinline', '');
  media.addEventListener('play', () => { $('btnPlay').textContent = 'Roko'; });
  media.addEventListener('pause', () => { $('btnPlay').textContent = 'Chalayein'; st.seekT = media.currentTime; st.dirty = true; });
  media.addEventListener('seeked', () => { st.dirty = true; });
  media.addEventListener('loadeddata', () => { st.dirty = true; });
  st.media = { el: media, url, isVideo, name: f.name };
  const mb = f.size / 1048576;
  $('fileInfo').textContent = mb.toFixed(1) + ' MB. Audio khul rahi hai...';
  const { pcm, duration } = await decodeFile(f, (p) => { $('fileInfo').textContent = mb.toFixed(1) + ' MB. Audio khul rahi hai... ' + Math.round(p * 100) + '%'; });
  st.pcm = pcm;
  st.duration = duration;
  st.speech = detectSpeech(pcm);
  st.captions = [];
  st.sel = -1;
  $('fileInfo').textContent = mb.toFixed(1) + ' MB, ' + fmtT(duration) + ' lamba, ' + st.speech.length + ' bolne wale hisse mile.';
  previewCard.hidden = true;
  dock.hidden = true;
  $('btnAlign').disabled = false;
  renderWarnings([]);
  setStatus('File tayyar hai. Ab script check karke "Timing banayein" dabayein.');
  st.dirty = true;
}

// ---------- worker (Whisper timing) ----------
function getWorker() {
  if (!st.worker) {
    st.worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
    st.worker.onmessage = (e) => { if (st.hooks) st.hooks(e.data || {}); };
    st.worker.onerror = () => { if (st.hooks) st.hooks({ type: 'error', message: 'Timing ka engine nahi chal saka.' }); };
  }
  return st.worker;
}
function stopWorker() {
  if (st.worker) st.worker.terminate();
  st.worker = null;
  st.hooks = null;
}

function loadModel(name) {
  return new Promise((resolve, reject) => {
    st.phase = 'load';
    st.pending = { reject };
    st.hooks = (m) => {
      if (m.type === 'loading') {
        setProgress('Model load ho raha hai... ' + Math.round(m.progress || 0) + '%', (m.progress || 0) / 100);
      } else if (m.type === 'ready') {
        st.hooks = null; st.pending = null; resolve();
      } else if (m.type === 'error') {
        st.hooks = null; st.pending = null; reject(new Error(m.message || 'model error'));
      }
    };
    getWorker().postMessage({ type: 'load', model: name });
  });
}

function runAsr(pcm, language, onProg) {
  return new Promise((resolve, reject) => {
    const id = ++st.runId;
    const w = getWorker();
    const WIN = 60 * 16000;
    const count = Math.max(1, Math.ceil(pcm.length / WIN));
    st.phase = 'run';
    st.pending = { reject };
    st.hooks = (m) => {
      if (m.type !== 'error' && m.id !== id) return;
      if (m.type === 'progress') onProg(m.done, m.total);
      else if (m.type === 'done') { st.hooks = null; st.pending = null; resolve(m.words || []); }
      else if (m.type === 'cancelled') { st.hooks = null; st.pending = null; reject(new Error('cancelled')); }
      else if (m.type === 'error') { st.hooks = null; st.pending = null; reject(new Error(m.message || 'run error')); }
    };
    for (let k = 0; k < count; k++) {
      const part = pcm.slice(k * WIN, Math.min(pcm.length, (k + 1) * WIN));
      w.postMessage({ type: 'chunk', id, index: k, pcm: part }, [part.buffer]);
    }
    w.postMessage({ type: 'run', id, count, language });
  });
}

function cancelWork() {
  if (st.phase === 'run' && st.worker) {
    st.worker.postMessage({ type: 'cancel' });
    return;
  }
  if (st.pending) {
    const p = st.pending;
    st.pending = null;
    stopWorker();
    p.reject(new Error('cancelled'));
  }
}

// ---------- timing ----------
// Script lines from the speech-to-text result (used when the member pastes no script).
// A new line starts after a pause longer than 0.6 s, so each line is one spoken phrase.
function asrToScript(asr) {
  const lines = [];
  let cur = [];
  asr.forEach((w, i) => {
    cur.push(w.text);
    const nx = asr[i + 1];
    if (nx && nx.start - w.end > 0.6) { lines.push(cur.join(' ')); cur = []; }
  });
  if (cur.length) lines.push(cur.join(' '));
  return lines.join('\n');
}

async function align() {
  if (st.busy) return;
  if (!st.media || !st.pcm) { setStatus('Pehle audio ya video chunein.'); return; }
  let script = $('script').value;
  const dual = S.dual;
  const auto = !parseScript(script, dual).words.length;   // no script: use the speech-to-text result
  st.busy = true;
  $('btnAlign').disabled = true;
  renderWarnings([]);
  const warnings = [];
  let asr = null;
  try {
    try {
      setProgress('Model tayyar ho raha hai...', null);
      await loadModel(S.model);
      setProgress('Awaaz se timing nikal rahe hain...', 0);
      asr = await runAsr(st.pcm, S.lang, (done, total) => {
        setProgress('Awaaz se timing nikal rahe hain... ' + done + ' / ' + total, done / total);
      });
    } catch (e) {
      if (e.message === 'cancelled') throw e;
      stopWorker();
      asr = null;
      warnings.push(auto
        ? 'Awaaz ki pehchan nahi ho saki (model download ya browser ka masla). Internet check karke dobara try karein.'
        : 'Awaaz ki pehchan poori nahi ho saki. Captions silence ke hisaab se timing par bani hain.');
    }
    if (auto) {
      if (!asr || !asr.length) throw new Error('Script nahi di, aur awaaz se lafz nahi mile. Script paste karke dobara try karein.');
      script = asrToScript(asr);
      $('script').value = script;
      saveSettings();
      warnings.push('Script nahi di thi, is liye awaaz se likha hua text bana hai. Lines mein theek kar lein.');
    }
    setProgress('Captions bana rahe hain...', 1);
    const r = makeCaptions({ script, dual, asr, speech: st.speech, duration: st.duration });
    st.captions = r.captions;
    st.sel = -1;
    const all = warnings.concat(r.warnings);
    const issues = checkCaptions(st.captions, st.duration);
    if (issues.short) all.push(issues.short + ' caption ka time 1 second se kam hai.');
    renderWarnings(all);
    const how = r.mode === 'asr' ? 'Timing awaaz se mili hai.' : 'Timing silence ke hisaab se bani hai.';
    setStatus(st.captions.length + ' captions bani. ' + how + ' Lines dekh kar theek karein.');
    previewCard.hidden = false;
    dock.hidden = false;
    renderLines();
    st.seekT = 0;
    seekTo(0);
    st.dirty = true;
    saveSettings();
    previewCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    if (e.message === 'cancelled') setStatus('Ruk gaye. Dobara "Timing banayein" dabayein.');
    else setStatus('Timing nahi ban saki: ' + e.message);
  } finally {
    st.busy = false;
    $('btnAlign').disabled = !st.pcm;
    $('progressBox').hidden = true;
    st.phase = '';
    st.pending = null;
  }
}

// ---------- lines editor ----------
function rescaleWords(c, oldS, oldE) {
  if (!c.words || !c.words.length || oldE <= oldS) return;
  const k = (c.end - c.start) / (oldE - oldS);
  c.words.forEach((w) => {
    w.start = c.start + (w.start - oldS) * k;
    w.end = c.start + (w.end - oldS) * k;
  });
}

function setText(i, value, which) {
  const c = st.captions[i];
  if (which === 'roman') { c.roman = value.trim(); }
  else {
    const txt = value.trim();
    if (!txt) return;
    c.text = txt;
    const parts = txt.split(/\s+/).filter(Boolean);
    const span = c.end - c.start;
    c.words = parts.map((w, k) => ({ text: w, start: c.start + span * k / parts.length, end: c.start + span * (k + 1) / parts.length }));
  }
  st.dirty = true;
  renderLines();
}

function nudge(i, field, d) {
  const c = st.captions[i];
  const prev = st.captions[i - 1], next = st.captions[i + 1];
  const oldS = c.start, oldE = c.end;
  if (field === 'start') {
    const lo = prev ? prev.end : 0;
    c.start = clamp(round2(c.start + d), lo, c.end - 0.5);
  } else {
    const hi = next ? next.start : st.duration;
    c.end = clamp(round2(c.end + d), c.start + 0.5, hi);
  }
  rescaleWords(c, oldS, oldE);
  seekTo(field === 'start' ? c.start : Math.max(c.start, c.end - 0.05));
  changed();
  renderLines();
}

function renderLines() {
  if (!st.captions.length) { linesEl.replaceChildren(el('p', { class: 'muted' }, ['Abhi koi line nahi.'])); return; }
  const parts = [];
  st.captions.forEach((c, i) => {
    parts.push(el('button', {
      type: 'button', class: 'linebtn' + (i === st.sel ? ' on' : ''),
      onclick: () => { st.sel = st.sel === i ? -1 : i; renderLines(); seekTo(st.captions[i].start); }
    }, [
      el('span', {}, [(i + 1) + '. ' + c.text]),
      el('small', { class: 'muted' }, [fmtT(c.start) + ' - ' + fmtT(c.end) + (c.roman ? '  |  ' + c.roman : '')])
    ]));
    if (i === st.sel) parts.push(editor(i));
  });
  linesEl.replaceChildren(...parts);
}

function editor(i) {
  const c = st.captions[i];
  const txt = el('textarea', { rows: '2', 'aria-label': 'Caption text' });
  txt.value = c.text;
  txt.addEventListener('change', () => setText(i, txt.value, 'main'));
  const kids = [el('label', { class: 'muted' }, ['Text']), txt];
  if (c.roman !== undefined && S.dual) {
    const rom = el('textarea', { rows: '2', 'aria-label': 'Roman text' });
    rom.value = c.roman || '';
    rom.addEventListener('change', () => setText(i, rom.value, 'roman'));
    kids.push(el('label', { class: 'muted' }, ['Roman']), rom);
  }
  const nb = (label, fn) => el('button', { type: 'button', class: 'ghost small', onclick: fn }, [label]);
  kids.push(el('div', { class: 'nudge' }, [
    nb('Shuru -0.2s', () => nudge(i, 'start', -0.2)),
    nb('Shuru +0.2s', () => nudge(i, 'start', 0.2)),
    nb('Akhir -0.2s', () => nudge(i, 'end', -0.2)),
    nb('Akhir +0.2s', () => nudge(i, 'end', 0.2))
  ]));
  return el('div', { class: 'editor' }, kids);
}

// ---------- style and kinetic sheet ----------
function renderStyles() {
  $('styleGrid').replaceChildren(...STYLES.map((s) => el('button', {
    type: 'button', class: 'opt' + (S.style === s.id ? ' on' : ''),
    'aria-pressed': String(S.style === s.id),
    onclick: () => { S.style = s.id; renderStyles(); changed(); }
  }, [s.name])));
}

function kinOptions() {
  const list = KINETIC.options(combo);
  comboIdx = String(list.length - 1);
  const sel = $('kinSel');
  sel.replaceChildren(
    el('option', { value: '' }, ['Standard captions (kinetic nahi)']),
    ...list.map((o, i) => el('option', { value: String(i) }, [(i + 1) + '. ' + o.label]))
  );
  if (S.kinIdx !== '' && Number(S.kinIdx) >= list.length) S.kinIdx = '';
  sel.value = S.kinIdx || '';
  $('comboBox').hidden = sel.value !== comboIdx;
}

function fillComboFields() {
  const base = combo || KINETIC.defaultKin(14, null);
  const fill = (id, pairs, val) => {
    $(id).replaceChildren(...pairs.map(([v, l]) => el('option', { value: v }, [l])));
    $(id).value = val;
  };
  fill('myStyle', Object.entries(KINETIC.STYLES).map(([id, s]) => [id, s.name]), base.style);
  fill('myFont', KINETIC.FONT_LIST, base.font || '');
  fill('myAnim', KINETIC.ANIMS, base.anim);
  $('mySpeed').value = String(base.speed || 1);
  $('myColor').value = base.color || '#f5c542';
  $('myHl').value = base.hl || '#ffe066';
}

// ---------- export ----------
async function startExport() {
  if (st.exporting) return;
  if (!st.media || !st.captions.length) { toast('Pehle timing banayein.'); return; }
  const fv = document.querySelector('input[name="fmt"]:checked').value;
  const alpha = fv === 'alpha';
  const format = fv === 'mp4' ? 'mp4' : 'webm';
  const media = st.media.el;
  if (!alpha) ensureAudio(media);
  st.exporting = true;
  st.exportAbort = new AbortController();
  media.pause();
  $('btnExport').disabled = true;
  $('exportBox').hidden = false;
  $('exportFill').style.width = '0%';
  $('exportText').textContent = 'Shuru ho raha hai... screen band na karein.';
  $('exportLinks').replaceChildren();
  try {
    const res = await exportVideo({
      canvas, el: media, duration: st.duration, format,
      signal: st.exportAbort.signal,
      audioTracks: alpha ? [] : audioTracksOf(media),
      drawAt: (t) => drawFrame(t, alpha),
      onProgress: (p) => {
        $('exportFill').style.width = Math.round(p * 100) + '%';
        $('exportText').textContent = 'Ban rahi hai... ' + Math.round(p * 100) + '%';
      }
    });
    const url = URL.createObjectURL(res.blob);
    const label = alpha ? 'Captions (transparent WebM)' : res.ext.toUpperCase();
    $('exportLinks').append(el('a', { class: 'btn primary wide', href: url, download: 'auto-caption.' + res.ext }, [
      'Download ' + label + ' (' + (res.blob.size / 1048576).toFixed(1) + ' MB)'
    ]));
    if (res.fellBack) toast('Ye phone MP4 nahi bana sakta, WebM bana hai.');
    $('exportText').textContent = 'Ho gaya. Download par tap karein.';
  } catch (e) {
    $('exportText').textContent = e.message === 'cancelled' ? 'Ruk gaya.' : e.message;
  } finally {
    st.exporting = false;
    st.exportAbort = null;
    $('btnExport').disabled = false;
    st.dirty = true;
  }
}

// ---------- clear saved data ----------
async function clearAll() {
  if (!confirm('Auto Caption ka saara saved data saaf karein? (settings, my combo, aur model ka cache)')) return;
  localStorage.removeItem(SET_KEY);
  localStorage.removeItem(COMBO_KEY);
  try { if (window.caches) await caches.delete('transformers-cache'); } catch (_) {}
  stopWorker();
  location.reload();
}

// ---------- bindings ----------
function bind() {
  const chk = (id, key) => {
    $(id).checked = !!S[key];
    $(id).addEventListener('change', () => { S[key] = $(id).checked; changed(); });
  };
  const val = (id, key, conv = (v) => v) => {
    $(id).value = String(S[key]);
    const set = () => { S[key] = conv($(id).value); changed(); };
    $(id).addEventListener('input', set);
    $(id).addEventListener('change', set);
  };
  chk('lafz', 'lafz');
  chk('greenBorder', 'greenBorder');
  chk('reel', 'reel');
  chk('dual', 'dual');
  val('sizeK', 'sizeK', Number);
  val('posY', 'posY', Number);
  val('bgColor', 'bgColor');
  val('lang', 'lang');
  val('model', 'model');
  $('sizeSel').addEventListener('change', () => { S.size = $('sizeSel').value; setFrameSize(); changed(); });
  $('bgColor').addEventListener('input', () => { S.bgColor = $('bgColor').value; changed(); });
  $('kinSel').addEventListener('change', () => {
    S.kinIdx = $('kinSel').value;
    $('comboBox').hidden = S.kinIdx !== comboIdx;
    changed();
  });
  $('script').value = S.script || '';
  $('script').addEventListener('input', () => { saveSettings(); });
  $('dual').addEventListener('change', () => { S.dual = $('dual').checked; saveSettings(); renderLines(); });
  $('file').addEventListener('change', async () => {
    const f = $('file').files && $('file').files[0];
    if (!f) return;
    $('fileName').textContent = f.name;
    $('bigWarn').hidden = f.size / 1048576 < LARGE_FILE_MB;
    $('btnAlign').disabled = true;
    try {
      await loadFile(f);
    } catch (e) {
      $('fileInfo').textContent = '';
      setStatus('Ye file khul nahi saki. MP4, WebM, MP3 ya WAV try karein.');
      st.pcm = null;
    }
  });
  $('btnAlign').addEventListener('click', align);
  $('openLines').addEventListener('click', () => { renderLines(); $('sheetLines').hidden = false; });
  $('btnCancel').addEventListener('click', cancelWork);
  $('btnPlay').addEventListener('click', () => {
    if (!st.media) return;
    const v = st.media.el;
    if (!v.paused) { v.pause(); return; }
    if (st.seekT >= st.duration - 0.05) st.seekT = 0;
    ensureAudio(v);
    v.currentTime = st.seekT;
    v.play().catch(() => toast('Chalane mein masla aaya. Dobara dabayein.'));
  });
  seekEl.addEventListener('pointerdown', () => { seekEl.dataset.drag = '1'; });
  seekEl.addEventListener('pointerup', () => { delete seekEl.dataset.drag; });
  seekEl.addEventListener('input', () => {
    if (!st.media) return;
    seekTo(Number(seekEl.value) / 1000 * st.duration);
  });
  $('openStyle').addEventListener('click', () => { renderStyles(); fillComboFields(); $('sheetStyle').hidden = false; });
  $('openExport').addEventListener('click', () => { $('sheetExport').hidden = false; });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => {
    b.closest('.sheet').hidden = true;
  }));
  $('btnExport').addEventListener('click', startExport);
  $('btnExportCancel').addEventListener('click', () => { if (st.exportAbort) st.exportAbort.abort(); });
  $('btnSrt').addEventListener('click', () => {
    if (!st.captions.length) { toast('Pehle timing banayein.'); return; }
    const url = URL.createObjectURL(srtBlob(formatSrt(st.captions)));
    const a = el('a', { href: url, download: 'auto-caption.srt' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });
  $('btnClear').addEventListener('click', clearAll);
  $('saveCombo').addEventListener('click', () => {
    combo = {
      style: $('myStyle').value, font: $('myFont').value, anim: $('myAnim').value,
      speed: Number($('mySpeed').value), color: $('myColor').value, hl: $('myHl').value
    };
    try { localStorage.setItem(COMBO_KEY, JSON.stringify(combo)); } catch (_) {}
    kinOptions();
    changed();
    toast('My combo save ho gaya. Ye option 15 mein hai.');
  });
  $('script').addEventListener('change', () => { saveSettings(); $('btnAlign').disabled = !st.pcm; });
  $('reel').addEventListener('change', () => { S.reel = $('reel').checked; changed(); });
  $('lafz').addEventListener('change', () => { S.lafz = $('lafz').checked; changed(); });
  $('greenBorder').addEventListener('change', () => { S.greenBorder = $('greenBorder').checked; changed(); });
}

function init() {
  setFrameSize();
  bind();
  renderStyles();
  kinOptions();
  fillComboFields();
  $('btnAlign').disabled = true;
  KINETIC.init(() => { st.dirty = true; });
  loadStandardFonts().then(() => { st.dirty = true; });
  requestAnimationFrame(tick);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
