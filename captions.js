// captions.js - draws captions onto a 2D canvas. Used by the live preview and by the export.
import { KINETIC } from './kinetic.js';

export const W = 720, H = 1280;          // 9:16 export size
export const GOLD = '#f5c542';
export const HL = '#ffe066';

// Standard styles. Roman and Urdu rows use their own fonts; colours are the defaults.
export const STYLES = [
  { id: 'greenbox', name: 'Green box (gold border)', fill: '#ffffff', box: '#127a4b', border: GOLD },
  { id: 'classic', name: 'Classic dark box', fill: '#ffffff', box: 'rgba(0,0,0,0.62)' },
  { id: 'plain', name: 'Plain with outline', fill: '#ffffff', stroke: '#000000' },
  { id: 'shadow', name: 'Shadow', fill: '#ffffff', shadow: 'rgba(0,0,0,0.9)' },
  { id: 'yellow', name: 'Yellow outline', fill: '#ffe066', stroke: '#000000' },
  { id: 'neon', name: 'Neon glow', fill: '#ffffff', glow: '#ff2bd6' },
  { id: 'pinkcard', name: 'Pink card', fill: '#3a0d1f', box: '#fbe3ea' },
  { id: 'hook', name: 'Hook line (big top)', fill: '#ffffff', box: '#127a4b', border: GOLD, hook: true },
  { id: 'bold', name: 'Bold caps', fill: '#ffffff', stroke: '#111111', upper: true },
  { id: 'bigurdu', name: 'Big Urdu', fill: '#ffffff', stroke: '#000000', big: true },
  { id: 'minimal', name: 'Minimal bar', fill: '#ffffff', box: 'rgba(0,0,0,0.45)' }
];

export const URDU_RE = /[؀-ۿݐ-ݿ]/;
const URDU_FONT = '"NotoNastaliq", "NotoNaskh", serif';
const ROMAN_FONT = '"PoppinsBlack", "Poppins", Arial, sans-serif';

export function hasUrdu(s) { return URDU_RE.test(String(s || '')); }

// Font faces for the standard styles (Nastaliq for Urdu, Naskh for Arabic words, Poppins for Roman).
export async function loadStandardFonts() {
  if (!document.fonts || !window.FontFace) return;
  const list = [
    ['NotoNastaliq', 'fonts/NotoNastaliqUrdu.woff2', 'normal'],
    ['NotoNaskh', 'fonts/NotoNaskhArabic.woff2', 'normal'],
    ['PoppinsBlack', 'fonts/Poppins-Black.woff2', '900']
  ];
  await Promise.all(list.map(([name, url, weight]) => {
    const f = new FontFace(name, 'url(' + new URL(url, import.meta.url).href + ')', { weight });
    return f.load().then(() => document.fonts.add(f)).catch(() => null);
  }));
}

// Fit one line inside maxW by shrinking the font.
function fitSize(ctx, text, family, base, maxW, weight) {
  let size = base;
  for (let i = 0; i < 40; i++) {
    ctx.font = (weight || '700') + ' ' + size + 'px ' + family;
    if (ctx.measureText(text).width <= maxW || size <= 18) break;
    size *= 0.94;
  }
  return size;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Find the caption active at time t (captions are sorted, non-overlapping).
export function activeAt(captions, t) {
  let lo = 0, hi = captions.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (captions[mid].start <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (found < 0) return null;
  const c = captions[found];
  return t <= c.end + 0.05 ? c : null;
}

// Draw one frame. opts: {style, sizeK (0.6-1.6), posY (0.5-0.95), lafz (bool), dual (bool), kin (kinetic settings or null), greenBorder}
export function drawCaptions(ctx, t, captions, opts, canvasW = W, canvasH = H) {
  const cap = activeAt(captions, t);
  if (!cap) return;
  const style = STYLES.find((s) => s.id === opts.style) || STYLES[0];
  const sizeK = opts.sizeK || 1;
  const posY = opts.posY || 0.8;
  const maxW = canvasW * 0.92;
  const cx = canvasW / 2;
  const cy = canvasH * posY;

  if (opts.kin) {
    const text = opts.lafz === false ? cap.text : cap.text;
    const rtl = hasUrdu(text);
    const c = { text, x: 0.5, y: posY, size: 0.062 * sizeK, rtl, font: rtl ? 'nast' : '', kin: opts.kin };
    // Word-by-word reel reveal: words appear one by one, the newest word animates.
    const revealed = revealCount(cap, t);
    if (revealed < cap.words.length && opts.reel) {
      c.text = cap.words.slice(0, Math.max(1, revealed)).map((w) => w.text).join(' ');
    }
    const lt = opts.reel ? Math.max(0, t - (cap.words[Math.max(0, revealed - 1)] || cap).start) : Math.max(0, t - cap.start);
    KINETIC.draw(ctx, canvasW, canvasH, c, lt, { urdu: '"NotoNastaliq", "NotoNaskh", serif' });
    return;
  }

  const big = style.big ? 1.25 : 1;
  const upper = style.upper && !hasUrdu(cap.text);
  const dual = opts.dual && cap.roman;
  const rowsText = [];
  const urduText = cap.text;
  const romanText = dual ? cap.roman : null;
  const urdu = hasUrdu(urduText);
  const mainFamily = urdu ? URDU_FONT : ROMAN_FONT;
  let base = canvasH * 0.052 * sizeK * big * (style.hook ? 1.5 : 1);
  if (urdu) base *= 1.35;
  const mainTxt = upper ? urduText.toUpperCase() : urduText;

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.direction = urdu ? 'rtl' : 'ltr';
  let y = cy;
  const sizeMain = fitSize(ctx, mainTxt, mainFamily, base, maxW - 40, urdu ? '400' : '900');
  const rows = [{ text: mainTxt, size: sizeMain, family: mainFamily, weight: urdu ? '400' : '900', rtl: urdu, main: true }];
  if (dual && romanText) {
    const rs = fitSize(ctx, romanText, ROMAN_FONT, sizeMain * 0.62, maxW - 40, '900');
    rows.push({ text: romanText, size: rs, family: ROMAN_FONT, weight: '900', rtl: false, main: false });
  }
  const lineGap = 1.25;
  const total = rows.reduce((a, r) => a + r.size * lineGap, 0);
  y = cy - total / 2 + rows[0].size * lineGap / 2;
  // box behind all rows
  const widths = rows.map((r) => { ctx.font = r.weight + ' ' + r.size + 'px ' + r.family; return ctx.measureText(r.text).width; });
  const boxW = Math.min(maxW, Math.max(...widths) + sizeMain * 0.9);
  const boxH = total + sizeMain * 0.4;
  if (style.box) {
    ctx.fillStyle = style.box;
    roundRect(ctx, cx - boxW / 2, cy - boxH / 2, boxW, boxH, sizeMain * 0.25);
    ctx.fill();
    if (style.border && opts.greenBorder !== false) {
      ctx.lineWidth = Math.max(3, sizeMain * 0.07);
      ctx.strokeStyle = style.border;
      roundRect(ctx, cx - boxW / 2, cy - boxH / 2, boxW, boxH, sizeMain * 0.25);
      ctx.stroke();
    }
  }
  rows.forEach((r, ri) => {
    ctx.font = r.weight + ' ' + r.size + 'px ' + r.family;
    if (style.glow) { ctx.shadowColor = style.glow; ctx.shadowBlur = r.size * 0.5; }
    if (style.shadow) { ctx.shadowColor = style.shadow; ctx.shadowBlur = r.size * 0.12; ctx.shadowOffsetY = r.size * 0.06; }
    if (r.main && opts.lafz && cap.words && cap.words.length && !dual) {
      drawLafz(ctx, cap, t, cx, y, r, style, canvasW);
    } else {
      if (style.stroke) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = r.size * 0.14;
        ctx.strokeStyle = style.stroke;
        ctx.strokeText(r.text, cx, y);
      }
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      ctx.fillStyle = r.main ? style.fill : (style.fill === '#3a0d1f' ? '#3a0d1f' : style.fill);
      if (!r.main && !style.box) ctx.fillStyle = style.fill;
      ctx.fillText(r.text, cx, y);
    }
    ctx.shadowBlur = 0;
    y += r.size * lineGap;
  });
  ctx.restore();
}

function revealCount(cap, t) {
  let n = 0;
  for (const w of cap.words) if (w.start <= t + 0.001) n++;
  return n;
}

// Lafz-ba-lafz: the word being spoken is gold, the others white. Drawn as one line.
function drawLafz(ctx, cap, t, cx, y, r, style, canvasW) {
  const words = cap.words;
  let active = -1;
  for (let i = 0; i < words.length; i++) if (words[i].start <= t) active = i;
  const full = words.map((w) => w.text).join(' ');
  ctx.font = r.weight + ' ' + r.size + 'px ' + r.family;
  const total = ctx.measureText(full).width;
  let x = cx - total / 2;
  const isRtl = r.rtl;
  ctx.textAlign = 'left';
  words.forEach((w, i) => {
    const seg = w.text + (i < words.length - 1 ? ' ' : '');
    const wWidth = ctx.measureText(seg).width;
    const drawX = isRtl ? (cx + total / 2 - (x - (cx - total / 2)) - wWidth) : x;
    ctx.fillStyle = i === active ? GOLD : '#ffffff';
    if (style.stroke) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = r.size * 0.14;
      ctx.strokeStyle = style.stroke;
      ctx.strokeText(seg, drawX, y);
    }
    ctx.fillText(seg, drawX, y);
    x += wWidth;
  });
  ctx.textAlign = 'center';
}

// Transparent overlay: clear the canvas first, draw only captions.
export function clearFrame(ctx, canvasW = W, canvasH = H) {
  ctx.clearRect(0, 0, canvasW, canvasH);
}

export function formatSrt(captions) {
  const pad = (n, l = 2) => String(Math.floor(n)).padStart(l, '0');
  const ts = (s) => {
    const ms = Math.round(s * 1000);
    return pad(ms / 3600000) + ':' + pad((ms % 3600000) / 60000) + ':' + pad((ms % 60000) / 1000) + ',' + pad(ms % 1000, 3);
  };
  return captions.map((c, i) => (i + 1) + '\n' + ts(c.start) + ' --> ' + ts(c.end) + '\n' + (c.roman ? c.text + '\n' + c.roman : c.text) + '\n').join('\n');
}
