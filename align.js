// align.js - pure timing logic. No DOM, no model. Used by the app and by the Node tests.
// The caption text is always the member's own script words, in order. Only timing comes from audio.

export const MAX_CHARS = 38;   // one line per caption, Urdu and Roman rows
export const MIN_DUR = 1.0;    // no caption shorter than this
export const GAP_SPLIT = 0.45; // silence longer than this starts a new phrase
const ABBR = new Set(['dr', 'mr', 'mrs', 'ms', 'prof', 'st', 'no', 'vs', 'etc', 'jr', 'sr', 'inc', 'ltd', 'co']);
const SENT_END = /[.!?۔؟]+$/;   // . ! ? ۔ ؟
const SOFT_END = /[,،;:؛]+$/;   // , ، ; : ؛

function isSentEnd(tok) {
  if (!SENT_END.test(tok)) return false;
  const base = tok.replace(SENT_END, '');
  if (!base) return false;
  if (/^\d+(\.\d+)?$/.test(base)) return false;          // 2.5. is not a sentence end
  if (base.length === 1) return false;                   // initials like "A."
  if (ABBR.has(base.toLowerCase())) return false;        // Dr. Mr. etc.
  return true;
}

// Script text -> flat word list. Dual mode lines look like "Urdu | Roman".
export function parseScript(text, dual) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const words = [];
  const romanLines = [];
  lines.forEach((raw, li) => {
    let main = raw;
    let roman = null;
    if (dual && raw.indexOf('|') >= 0) {
      const i = raw.indexOf('|');
      main = raw.slice(0, i).trim();
      roman = raw.slice(i + 1).trim();
    }
    const toks = main.split(/\s+/).filter(Boolean);
    const lineChars = toks.join(' ').length;
    let c = 0;
    toks.forEach((t, ti) => {
      words.push({
        text: t,
        line: li,
        lineEnd: ti === toks.length - 1,
        sentEnd: isSentEnd(t),
        softEnd: SOFT_END.test(t),
        lineStart: c,
        lineChars
      });
      c += t.length + 1;
    });
    romanLines[li] = roman;
  });
  return { words, romanLines };
}

const joinLen = (ws) => ws.map((w) => w.text).join(' ').length;

// Greedy packing into captions of at most maxChars, breaking at sentence ends and script line ends.
// Returns [{from, to}] inclusive word indices.
export function packUnits(words, romanLines, dual, maxChars = MAX_CHARS) {
  const units = [];
  let from = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const cur = words.slice(from, i + 1);
    let over = joinLen(cur) > maxChars && i > from;
    if (!over && dual && romanLines[w.line]) {
      // Roman row must also fit one line: estimate its share for this slice.
      const rl = romanLines[w.line].length;
      const share = (cur[cur.length - 1].lineStart + w.text.length) / Math.max(1, w.lineChars);
      const startShare = cur[0].lineStart / Math.max(1, w.lineChars);
      if (rl * (share - startShare) > maxChars && i > from) over = true;
    }
    if (over) {
      units.push({ from, to: i - 1 });
      from = i;
    }
    const last = i === words.length - 1;
    const wNow = words[i];
    if (wNow.lineEnd || wNow.sentEnd || last) {
      units.push({ from, to: i });
      from = i + 1;
    } else if (wNow.softEnd && joinLen(words.slice(from, i + 1)) >= 18) {
      units.push({ from, to: i });
      from = i + 1;
    }
  }
  return units.filter((u) => u.to >= u.from);
}

// Split the roman row of one line by the share of Urdu characters covered by a caption.
function romanSlice(roman, w0, w1) {
  if (!roman) return null;
  const parts = roman.split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const weights = parts.map((p) => p.length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const lineChars = w1.lineChars || 1;
  const c0 = w0.lineStart / lineChars;
  const c1 = (w1.lineStart + w1.text.length) / lineChars;
  let acc = 0;
  const out = [];
  parts.forEach((p, i) => {
    const mid = (acc + weights[i] / 2) / total;
    if (mid >= c0 - 0.001 && mid <= c1 + 0.001) out.push(p);
    acc += weights[i];
  });
  return out.join(' ') || null;
}

// Speech fraction of [s, e] given VAD spans [[a,b],...].
function speechFrac(s, e, spans) {
  if (e <= s) return 0;
  let got = 0;
  for (const [a, b] of spans) {
    const o = Math.min(e, b) - Math.max(s, a);
    if (o > 0) got += o;
    if (a > e) break;
  }
  return got / (e - s);
}

// Map a fractional index into the ASR word list (linear between word starts).
function tAt(A, x) {
  const m = A.length;
  if (x <= 0) return A[0].start;
  if (x >= m) return A[m - 1].end;
  const i = Math.floor(x);
  const f = x - i;
  const a = A[i].start;
  const b = i + 1 < m ? A[i + 1].start : A[m - 1].end;
  return a + (b - a) * f;
}

// Audio-based timing: ASR words -> phrases -> proportional script allocation -> index mapping.
// Returns null when there is nothing usable (caller falls back to silence timing).
export function alignWords(words, asr, speech, duration) {
  const N = words.length;
  const clean = (asr || [])
    .filter((w) => w && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start &&
      (w.end - w.start) <= 2.5 && String(w.text || '').trim())
    .map((w) => ({ text: String(w.text).trim(), start: Math.max(0, w.start), end: Math.min(duration, w.end) }))
    .sort((a, b) => a.start - b.start);
  // Music and noise: drop ASR words that sit mostly outside detected speech.
  const kept = speech && speech.length
    ? clean.filter((w) => speechFrac(w.start, w.end, speech) >= 0.3)
    : clean;
  if (!kept.length || !N) return null;

  const phrases = [];
  let cur = [kept[0]];
  for (let i = 1; i < kept.length; i++) {
    if (kept[i].start - kept[i - 1].end > GAP_SPLIT) { phrases.push(cur); cur = []; }
    cur.push(kept[i]);
  }
  phrases.push(cur);

  const M = kept.length;
  const times = new Array(N);
  let cum = 0;
  for (const A of phrases) {
    const lo = Math.round((cum / M) * N);
    cum += A.length;
    const hi = Math.round((cum / M) * N);
    const n = hi - lo;
    const m = A.length;
    for (let i = 0; i < n; i++) {
      times[lo + i] = {
        start: tAt(A, (i * m) / n),
        end: tAt(A, ((i + 1) * m) / n)
      };
    }
  }
  // Monotone, no zero-length words, inside the clip.
  let prev = 0;
  for (let i = 0; i < N; i++) {
    const t = times[i] || { start: prev, end: prev + 0.1 };
    const s = Math.min(duration, Math.max(prev, t.start));
    const e = Math.min(duration, Math.max(s + 0.08, t.end));
    times[i] = { start: s, end: e };
    prev = e;
  }
  return times;
}

// Silence-based timing: spread script words over the detected speech time (by character share).
export function silenceWords(words, speech, duration) {
  let spans = (speech && speech.length) ? speech : [[0, duration]];
  const total = spans.reduce((a, [s, e]) => a + (e - s), 0) || duration;
  const timeAt = (t) => {
    let acc = 0;
    for (const [s, e] of spans) {
      const len = e - s;
      if (t <= acc + len) return s + (t - acc);
      acc += len;
    }
    return spans[spans.length - 1][1];
  };
  const weights = words.map((w) => w.text.length + 1);
  const W = weights.reduce((a, b) => a + b, 0) || 1;
  const out = [];
  let acc = 0;
  for (let i = 0; i < words.length; i++) {
    const f0 = acc / W, f1 = (acc + weights[i]) / W;
    out.push({ start: timeAt(f0 * total), end: Math.max(timeAt(f1 * total), timeAt(f0 * total) + 0.08) });
    acc += weights[i];
  }
  return out;
}

// Build captions from word units and timings.
export function buildCaptions(words, times, romanLines, dual) {
  const units = packUnits(words, romanLines, dual);
  return units.map(({ from, to }) => {
    const ws = [];
    for (let i = from; i <= to; i++) ws.push({ text: words[i].text, start: times[i].start, end: times[i].end });
    const caption = {
      start: times[from].start,
      end: times[to].end,
      text: ws.map((w) => w.text).join(' '),
      words: ws
    };
    if (dual) caption.roman = romanSlice(romanLines[words[from].line], words[from], words[to]);
    return caption;
  });
}

// Pause snapping, one-to-one: each silence gap can move at most one caption boundary.
export function snapBoundaries(caps, speech) {
  if (!speech || speech.length < 2) return caps;
  const gaps = [];
  for (let k = 0; k < speech.length - 1; k++) {
    const g0 = speech[k][1], g1 = speech[k + 1][0];
    if (g1 - g0 >= 0.25) gaps.push({ mid: (g0 + g1) / 2, used: false });
  }
  for (let k = 0; k < caps.length - 1; k++) {
    const t = caps[k].end;
    let best = null;
    for (const g of gaps) {
      if (g.used) continue;
      const d = Math.abs(g.mid - t);
      if (d <= 0.3 && (!best || d < best.d)) best = { g, d };
    }
    if (best) {
      best.g.used = true;
      const nt = best.g.mid;
      if (nt > caps[k].start + 0.2 && nt < caps[k + 1].end - 0.2) {
        caps[k].end = nt;
        caps[k].words[caps[k].words.length - 1].end = nt;
        caps[k + 1].start = nt;
        caps[k + 1].words[0].start = nt;
      }
    }
  }
  return caps;
}

// Minimum 1 s per caption: merge with a neighbour if the merged text still fits one line,
// otherwise push the end forward and move the next caption along (cascading).
export function enforceMin(caps, duration) {
  const mergeCaps = (a, b) => ({
    start: a.start,
    end: b.end,
    text: a.text + ' ' + b.text,
    words: a.words.concat(b.words),
    roman: a.roman && b.roman ? a.roman + ' ' + b.roman : (a.roman || b.roman || null)
  });
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < caps.length; i++) {
      const c = caps[i];
      if (c.end - c.start >= MIN_DUR) continue;
      const nx = caps[i + 1], pv = caps[i - 1];
      if (nx && c.text.length + 1 + nx.text.length <= MAX_CHARS) {
        caps.splice(i, 2, mergeCaps(c, nx)); changed = true; break;
      }
      if (pv && pv.text.length + 1 + c.text.length <= MAX_CHARS) {
        caps.splice(i - 1, 2, mergeCaps(pv, c)); changed = true; break;
      }
    }
  }
  for (let i = 0; i < caps.length; i++) {
    const c = caps[i];
    if (c.end - c.start < MIN_DUR) c.end = c.start + MIN_DUR;
    if (c.end > duration) c.end = Math.max(c.start, duration);
    const nx = caps[i + 1];
    if (nx && nx.start < c.end) {
      nx.start = c.end;
      if (nx.words.length) nx.words[0].start = Math.max(nx.words[0].start, c.end);
    }
    if (nx && nx.end < nx.start + 0.05) nx.end = nx.start + 0.05;
  }
  return caps;
}

// Full pipeline. Returns { captions, mode, warnings }.
export function makeCaptions({ script, dual = false, asr = null, speech = [], duration }) {
  const { words, romanLines } = parseScript(script, dual);
  const warnings = [];
  if (!words.length) return { captions: [], mode: 'none', warnings: ['Script khali hai.'] };
  let times = asr ? alignWords(words, asr, speech, duration) : null;
  let mode = 'asr';
  if (!times) {
    mode = 'silence';
    times = silenceWords(words, speech, duration);
    warnings.push(asr ? 'Audio se bol nahi mile. Silence timing use hui.' : 'Model available nahi tha. Silence timing use hui.');
  }
  let caps = buildCaptions(words, times, romanLines, dual);
  if (mode === 'asr') caps = snapBoundaries(caps, speech);
  caps = enforceMin(caps, duration);
  const short = caps.filter((c) => c.end - c.start < MIN_DUR - 1e-6).length;
  if (short) warnings.push(short + ' caption(s) clip ki akhri hadd par chhote reh gaye.');
  return { captions: caps, mode, warnings };
}

// Sanity check used by tests and the UI.
export function checkCaptions(caps, duration) {
  const issues = { short: 0, overlap: 0, outside: 0, nonMonotone: 0, long: 0 };
  caps.forEach((c, i) => {
    if (c.end - c.start < MIN_DUR - 1e-6) issues.short++;
    if (c.start < -1e-6 || c.end > duration + 1e-6) issues.outside++;
    if (c.text.length > MAX_CHARS) issues.long++;
    if (i > 0) {
      if (c.start < caps[i - 1].end - 1e-6) issues.overlap++;
      if (c.start < caps[i - 1].start) issues.nonMonotone++;
    }
  });
  return issues;
}
