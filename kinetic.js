/* Kinetic typography: 6 base styles, 8 ready-made combos, 1 user-built combo, 8 animations.
   Pure drawing helpers. app.js calls KINETIC.draw() for text clips that have a `kin` setting. */

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FAM = {
  anton: '"KAnton", Impact, "Arial Narrow", sans-serif',
  bebas: '"KBebas", Impact, "Arial Narrow", sans-serif',
  poppins: '"KPoppins", system-ui, Arial, sans-serif',
  dancing: '"KDancing", "Brush Script MT", cursive',
  pacifico: '"KPacifico", "Brush Script MT", cursive'
};
const FONT_FILES = [
  ['KAnton', 'fonts/Anton.woff2', '400'],
  ['KBebas', 'fonts/BebasNeue.woff2', '400'],
  ['KPoppins', 'fonts/Poppins-Black.woff2', '900'],
  ['KDancing', 'fonts/DancingScript.woff2', '700'],
  ['KPacifico', 'fonts/Pacifico.woff2', '400']
];
const FONT_LIST = [
  ['', 'Same as style'], ['anton', 'Anton (bold)'], ['bebas', 'Bebas (tall caps)'],
  ['poppins', 'Poppins Black'], ['dancing', 'Dancing Script (script)'], ['pacifico', 'Pacifico (fun)']
];

// 6 base styles. Colours and animation here are the style defaults.
const STYLES = {
  bold3d: { name: '3D Bold', font: 'anton', upper: true, fill: '#ffffff', extrude: '#1a1a1a', extN: 8, track: 0.02, color: '#ffffff', anim: 'pop' },
  script: { name: 'Script', font: 'dancing', upper: false, fill: '#fff3c4', glow: '#000000', glowBlur: 0.25, track: 0, color: '#fff3c4', anim: 'blur' },
  stack: { name: 'Stacked Caps', font: 'bebas', upper: true, fill: '#ffffff', stack: true, shadow: 'rgba(0,0,0,0.55)', track: 0.01, color: '#ffffff', anim: 'drop' },
  neon: { name: 'Neon Glow', font: 'poppins', upper: true, fill: '#ffffff', glow: '#ff2bd6', glowBlur: 0.6, track: 0.01, color: '#ffffff', anim: 'blur' },
  retro: { name: 'Retro Offset', font: 'pacifico', upper: false, fill: '#ffe066', extrude: '#d62828', extN: 5, offsetBy: 0.05, track: 0, color: '#ffe066', anim: 'rotate' },
  pop: { name: 'Pop Box', font: 'poppins', upper: false, fill: '#ffffff', stroke: '#111111', strokeW: 0.14, box: '#127a4b', track: 0, color: '#ffffff', anim: 'slide' }
};

const ANIMS = [
  ['pop', 'Pop in'], ['blur', 'Blur in'], ['slide', 'Slide in'], ['rotate', 'Spin in'],
  ['shake', 'Shake'], ['type', 'Typewriter'], ['highlight', 'Highlight sweep'], ['drop', 'Drop in']
];
const ANIM_NAMES = Object.fromEntries(ANIMS);

// 8 ready-made combos (style + colour + animation + speed).
const COMBOS = [
  { label: 'Gold 3D Zoom', style: 'bold3d', color: '#f5c542', anim: 'pop', speed: 1 },
  { label: 'Green Caption Pop', style: 'pop', color: '#ffffff', anim: 'slide', speed: 1 },
  { label: 'Neon Night Blur', style: 'neon', color: '#00f0ff', anim: 'blur', speed: 1 },
  { label: 'Soft Script Slide', style: 'script', color: '#fff3c4', anim: 'slide', speed: 0.8 },
  { label: 'Stacked Punch', style: 'stack', color: '#ffffff', anim: 'drop', speed: 1.2 },
  { label: 'Retro Shake', style: 'retro', color: '#ffe066', anim: 'shake', speed: 1 },
  { label: 'Typewriter Caps', style: 'bold3d', color: '#ffffff', anim: 'type', speed: 1.5 },
  { label: 'Highlight Sweep', style: 'pop', color: '#ffffff', anim: 'highlight', speed: 1, hl: '#ffe066' }
];

// The 15 options: 6 base styles, 8 combos, and the user's own combo (slot 15).
function options(mine) {
  const out = [];
  for (const [id, s] of Object.entries(STYLES)) {
    out.push({ label: s.name + ' (style)', style: id, color: s.color, anim: s.anim, speed: 1 });
  }
  for (const c of COMBOS) out.push(Object.assign({}, c));
  const m = mine || { style: 'bold3d', color: '#f5c542', anim: 'pop', speed: 1, hl: '#ffe066' };
  out.push(Object.assign({ label: 'My combo (you build it)' }, m));
  return out;
}

function defaultKin(optionIndex, mine) {
  const o = options(mine)[optionIndex] || options(mine)[0];
  return { style: o.style, color: o.color, anim: o.anim, speed: o.speed, font: '', hl: o.hl || '#ffe066' };
}

const easeOut = (p) => 1 - Math.pow(1 - p, 3);
const easeBack = (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };
const bounce = (p) => {
  const n = 7.5625, d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
  if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
  return n * (p -= 2.625 / d) * p + 0.984375;
};

// Animation state at local time lt (seconds into the clip).
function animState(name, lt, speed, W, H) {
  const IN = 0.6 / speed;
  const p = clamp(lt / IN, 0, 1);
  const e = easeOut(p);
  const s = { dx: 0, dy: 0, sc: 1, rot: 0, a: 1, bl: 0, reveal: 1, hl: 1 };
  switch (name) {
    case 'pop': s.sc = 0.2 + 0.8 * easeBack(p); s.a = Math.min(1, p * 2); break;
    case 'blur': s.bl = (1 - e) * 14; s.a = Math.min(1, p * 1.5); break;
    case 'slide': s.dx = -(1 - e) * 0.7 * W; s.a = Math.min(1, p * 2); break;
    case 'rotate': s.rot = -(1 - e) * 0.6; s.sc = 0.5 + 0.5 * e; s.a = Math.min(1, p * 2); break;
    case 'shake': {
      s.sc = 0.4 + 0.6 * easeBack(p);
      const amp = 0.012 * W * Math.min(1, lt * 2);
      s.dx = Math.sin(lt * speed * 38) * amp;
      s.dy = Math.cos(lt * speed * 31) * amp * 0.6;
      break;
    }
    case 'type': s.reveal = e; break;
    case 'highlight': s.hl = e; break;
    case 'drop': s.dy = -(1 - bounce(p)) * 0.45 * H; s.a = Math.min(1, p * 3); break;
    default: break;
  }
  return s;
}

function fontFor(c, opts) {
  if (c.rtl || c.font === 'nast') return opts && opts.urdu ? opts.urdu : 'serif';
  const k = c.kin || {};
  return FAM[k.font || (STYLES[k.style] || STYLES.bold3d).font];
}

function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function draw(ctx, W, H, c, lt, opts) {
  const k = c.kin || defaultKin(0);
  const st = STYLES[k.style] || STYLES.bold3d;
  const urdu = !!(c.rtl || c.font === 'nast');
  const speed = clamp(k.speed || 1, 0.25, 3);
  const raw = String(c.text || '').trim();
  if (!raw) return;
  // A caption is always ONE line: no word-by-word stacking, no newlines.
  let lines = [raw.replace(/\s+/g, ' ')];
  if (st.upper && !urdu) lines = lines.map((l) => l.toUpperCase());
  let size = (c.size || 0.1) * H * (st.stack ? 1.15 : 1);
  const fam = fontFor(c, opts);
  const color = k.color || st.fill;
  // Fit to width: shrink the font so the line is at most 92% of the frame width.
  const measure = (px) => {
    ctx.save();
    ctx.font = '900 ' + px + 'px ' + fam;
    if ('letterSpacing' in ctx) ctx.letterSpacing = (st.track * px).toFixed(2) + 'px';
    const w = ctx.measureText(lines[0]).width;
    ctx.restore();
    return w;
  };
  const wMax = W * 0.92;
  const w0 = measure(size);
  if (w0 > wMax) size *= wMax / w0;
  const anim = animState(k.anim || 'pop', Math.max(0, lt), speed, W, H);
  const cx = c.x * W + anim.dx, cy = c.y * H + anim.dy;
  const lineH = size * 1.12;
  const total = lines.reduce((a, l) => a + l.length, 0);
  const shown = Math.round(total * anim.reveal);
  ctx.save();
  ctx.globalAlpha *= clamp((opts && opts.alpha != null ? opts.alpha : 1) * anim.a, 0, 1);
  ctx.translate(cx, cy);
  ctx.rotate(anim.rot);
  ctx.scale(anim.sc, anim.sc);
  if (anim.bl > 0.2 && ctx.filter !== undefined) ctx.filter = 'blur(' + anim.bl.toFixed(1) + 'px)';
  ctx.direction = urdu ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 ' + size + 'px ' + fam;
  if ('letterSpacing' in ctx) ctx.letterSpacing = (st.track * size).toFixed(2) + 'px';
  let used = 0;
  const top = -(lines.length - 1) * lineH / 2;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const maxW = Math.max(1, ...widths);
  // Highlight sweep or caption box behind the text
  if (st.box || k.anim === 'highlight') {
    const pad = size * 0.3;
    const bh = lines.length * lineH + pad * 2;
    const bw = maxW + pad * 2;
    if (st.box) { ctx.fillStyle = st.box; rrect(ctx, -bw / 2, top - lineH / 2 - pad, bw, bh, size * 0.25); ctx.fill(); }
    if (k.anim === 'highlight') {
      ctx.fillStyle = k.hl || '#ffe066';
      const sw = (maxW + pad) * anim.hl;
      rrect(ctx, -maxW / 2 - pad / 2, top - lineH * 0.5, sw, lineH * lines.length, size * 0.12);
      ctx.fill();
    }
  }
  lines.forEach((l, i) => {
    const y = top + i * lineH;
    const remain = Math.max(0, shown - used);
    used += l.length;
    const part = k.anim === 'type' ? l.slice(0, remain) : l;
    if (!part) return;
    if (st.glow) { ctx.shadowColor = st.glow; ctx.shadowBlur = size * st.glowBlur; }
    if (st.shadow) { ctx.shadowColor = st.shadow; ctx.shadowOffsetY = size * 0.05; ctx.shadowBlur = size * 0.08; }
    if (st.extrude) {
      ctx.fillStyle = st.extrude;
      const off = (st.offsetBy || 0.04) * size;
      for (let j = st.extN; j >= 1; j--) ctx.fillText(part, j * off * 0.6, y + j * off * 0.6);
    }
    if (st.stroke) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = size * st.strokeW;
      ctx.strokeStyle = st.stroke;
      ctx.strokeText(part, 0, y);
    }
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.fillStyle = color;
    ctx.fillText(part, 0, y);
  });
  ctx.restore();
}

// Load the bundled fonts once; call done() when they are ready so the preview redraws.
function init(done) {
  if (!document.fonts || !window.FontFace) { if (done) done(); return; }
  const jobs = FONT_FILES.map(([name, url, weight]) => {
    const f = new FontFace(name, 'url(' + new URL(url, import.meta.url).href + ')', { weight: weight });
    return f.load().then(() => document.fonts.add(f)).catch(() => null);
  });
  Promise.all(jobs).then(() => { if (done) done(); });
}

export const KINETIC = { STYLES, COMBOS, ANIMS, ANIM_NAMES, FONT_LIST, options, defaultKin, draw, init };
