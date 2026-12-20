// Neural network (MLP) for licence-plate OCR + plate detection pipeline.
// The network is created and trained HERE, in the browser, on glyphs rendered to a
// canvas. No pre-trained weights are shipped. Pipeline for a photo:
//   grayscale → adaptive threshold → connected components → line grouping →
//   glyph normalisation (20×20 in 28×28, centre of mass) → MLP → plate format.

export const CHARS = '0123456789ABCDEFGHJKLMNPRSTUVWXYZ';   // 33 classes (no I, O, Q)
const N_IN = 784, N_HID = 48, N_OUT = CHARS.length;
const FONTS = ['900 30px "Arial Black", Arial', '800 30px Arial', '700 30px Arial', '700 30px "Courier New"', '700 30px Georgia', '700 30px Verdana', '700 30px Tahoma', '700 30px "Trebuchet MS"', 'italic 700 30px Arial', '30px Arial', '900 32px "Arial Black", Arial'];

function rng(seed = 12345) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/* ------------------------------------------------------------------ MLP */
export class MLP {
  constructor() {
    const r = rng(7);
    const g = (n) => Math.sqrt(2 / n);
    this.W1 = new Float32Array(N_HID * N_IN); this.b1 = new Float32Array(N_HID);
    this.W2 = new Float32Array(N_OUT * N_HID); this.b2 = new Float32Array(N_OUT);
    for (let i = 0; i < this.W1.length; i++) this.W1[i] = (r() * 2 - 1) * g(N_IN);
    for (let i = 0; i < this.W2.length; i++) this.W2[i] = (r() * 2 - 1) * g(N_HID);
    this.vW1 = new Float32Array(this.W1.length); this.vb1 = new Float32Array(N_HID);
    this.vW2 = new Float32Array(this.W2.length); this.vb2 = new Float32Array(N_OUT);
    this.trained = false; this.accuracy = null; this.loss = null;
  }

  forward(x, keep = false) {
    const h = new Float32Array(N_HID);
    for (let j = 0; j < N_HID; j++) {
      let s = this.b1[j]; const off = j * N_IN;
      for (let i = 0; i < N_IN; i++) if (x[i]) s += this.W1[off + i] * x[i];
      h[j] = s > 0 ? s : 0;
    }
    const z = new Float32Array(N_OUT); let max = -1e9;
    for (let k = 0; k < N_OUT; k++) {
      let s = this.b2[k]; const off = k * N_HID;
      for (let j = 0; j < N_HID; j++) s += this.W2[off + j] * h[j];
      z[k] = s; if (s > max) max = s;
    }
    let sum = 0; for (let k = 0; k < N_OUT; k++) { z[k] = Math.exp(z[k] - max); sum += z[k]; }
    for (let k = 0; k < N_OUT; k++) z[k] /= sum;
    return keep ? { h, p: z } : z;
  }

  predict(x) {
    const p = this.forward(x);
    let best = 0; for (let k = 1; k < N_OUT; k++) if (p[k] > p[best]) best = k;
    return { label: CHARS[best], index: best, confidence: p[best], probs: p };
  }

  /** One SGD-with-momentum epoch over a shuffled sample array [{x, y}]. */
  epoch(samples, lr = 0.09, batch = 20, momentum = 0.9) {
    const idx = samples.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    let loss = 0;
    for (let start = 0; start < idx.length; start += batch) {
      const chunk = idx.slice(start, start + batch);
      const gW1 = new Float32Array(this.W1.length), gb1 = new Float32Array(N_HID), gW2 = new Float32Array(this.W2.length), gb2 = new Float32Array(N_OUT);
      for (const si of chunk) {
        const { x, y } = samples[si];
        const { h, p } = this.forward(x, true);
        loss += -Math.log(Math.max(1e-9, p[y]));
        const dz = new Float32Array(N_OUT);
        for (let k = 0; k < N_OUT; k++) dz[k] = p[k] - (k === y ? 1 : 0);
        for (let k = 0; k < N_OUT; k++) {
          gb2[k] += dz[k]; const off = k * N_HID;
          for (let j = 0; j < N_HID; j++) if (h[j]) gW2[off + j] += dz[k] * h[j];
        }
        const dh = new Float32Array(N_HID);
        for (let j = 0; j < N_HID; j++) { let s = 0; for (let k = 0; k < N_OUT; k++) s += this.W2[k * N_HID + j] * dz[k]; dh[j] = h[j] > 0 ? s : 0; }
        for (let j = 0; j < N_HID; j++) {
          if (!dh[j]) continue;
          gb1[j] += dh[j]; const off = j * N_IN;
          for (let i = 0; i < N_IN; i++) if (x[i]) gW1[off + i] += dh[j] * x[i];
        }
      }
      const n = chunk.length, lrN = lr / n;
      for (let i = 0; i < this.W1.length; i++) { this.vW1[i] = momentum * this.vW1[i] - lrN * gW1[i]; this.W1[i] += this.vW1[i]; }
      for (let i = 0; i < this.b1.length; i++) { this.vb1[i] = momentum * this.vb1[i] - lrN * gb1[i]; this.b1[i] += this.vb1[i]; }
      for (let i = 0; i < this.W2.length; i++) { this.vW2[i] = momentum * this.vW2[i] - lrN * gW2[i]; this.W2[i] += this.vW2[i]; }
      for (let i = 0; i < this.b2.length; i++) { this.vb2[i] = momentum * this.vb2[i] - lrN * gb2[i]; this.b2[i] += this.vb2[i]; }
    }
    return loss / Math.max(1, samples.length);
  }
}

/* ------------------------------------------------------- glyph normalise */
/** Resize a float grayscale crop (ink = 1, background = 0) to MNIST-style 28×28. */
export function normalizeGlyph(crop, w, h) {
  const out = new Float32Array(N_IN);
  const side = Math.max(w, h); if (!side) return out;
  const scale = 20 / side;
  const tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
  const tmp = new Float32Array(28 * 28);
  const ox = Math.floor((28 - tw) / 2), oy = Math.floor((28 - th) / 2);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      const sx = Math.min(w - 1, Math.max(0, Math.round((tx + 0.5) / scale - 0.5)));
      const sy = Math.min(h - 1, Math.max(0, Math.round((ty + 0.5) / scale - 0.5)));
      tmp[(oy + ty) * 28 + ox + tx] = crop[sy * w + sx];
    }
  }
  // shift so the centre of mass sits at (14, 14)
  let sx = 0, sy = 0, m = 0;
  for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) { const v = tmp[y * 28 + x]; m += v; sx += x * v; sy += y * v; }
  if (m > 1e-6) {
    const dx = Math.round(14 - sx / m), dy = Math.round(14 - sy / m);
    for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < 28 && ny >= 0 && ny < 28) out[ny * 28 + nx] = tmp[y * 28 + x];
    }
  } else out.set(tmp);
  return out;
}

/* --------------------------------------------------- synthetic training set */
const glyphCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
function renderGlyph(ch, r) {
  if (!glyphCanvas) return new Float32Array(N_IN);
  glyphCanvas.width = 40; glyphCanvas.height = 40;
  const ctx = glyphCanvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#f4f4f4'; ctx.fillRect(0, 0, 40, 40);
  ctx.save();
  ctx.translate(20 + (r() - 0.5) * 3, 29 + (r() - 0.5) * 3);
  ctx.rotate((r() - 0.5) * 0.14);
  ctx.fillStyle = '#0d0d0d';
  ctx.font = FONTS[Math.floor(r() * FONTS.length)];
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(ch, 0, 0);
  if (r() < 0.45) ctx.fillText(ch, 1, 0);          // stroke thickening augmentation
  ctx.restore();
  const d = ctx.getImageData(0, 0, 40, 40).data;
  // invert to ink = 1, add noise, crop to bounding box
  let minX = 40, maxX = -1, minY = 40, maxY = -1;
  const g = new Float32Array(40 * 40);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    const i = (y * 40 + x) * 4;
    let v = 1 - ((d[i] + d[i + 1] + d[i + 2]) / 3) / 255;
    v = Math.min(1, Math.max(0, v * 1.15 - 0.08 + (r() - 0.5) * 0.06));
    g[y * 40 + x] = v;
    if (v > 0.35) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (maxX < 0) return new Float32Array(N_IN);
  const w = maxX - minX + 1, h = maxY - minY + 1;
  const crop = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) crop[y * w + x] = g[(minY + y) * 40 + minX + x];
  return normalizeGlyph(crop, w, h);
}

export function buildDataset(perChar = 10) {
  const r = rng(2024);
  const samples = [];
  for (let c = 0; c < CHARS.length; c++) for (let k = 0; k < perChar; k++) samples.push({ x: renderGlyph(CHARS[c], r), y: c, ch: CHARS[c], k });
  return samples;
}

/** Train a fresh network. Returns {mlp, accuracy, loss, epochs, trainCount, testCount, ms}. */
export async function trainModel({ perChar = 12, epochs = 10, onProgress = null } = {}) {
  const t0 = performance.now();
  const all = buildDataset(perChar);
  // hold out every 6th sample of each class for an honest accuracy figure
  const train = all.filter(s => s.k % 6 !== 0);
  const test = all.filter(s => s.k % 6 === 0);
  const mlp = new MLP();
  let loss = 0;
  for (let e = 0; e < epochs; e++) {
    const lr = 0.09 * Math.pow(0.86, e);                 // exponential decay keeps the higher-epoch runs stable
    loss = mlp.epoch(train.map(s => ({ x: s.x, y: s.y })), lr, 16, 0.85);
    if (onProgress) onProgress({ epoch: e + 1, epochs, loss });
    await new Promise(r => setTimeout(r, 0));         // keep the UI responsive
  }
  let correct = 0;
  for (const s of test) if (mlp.predict(s.x).label === s.ch) correct++;
  mlp.accuracy = correct / Math.max(1, test.length); mlp.loss = loss; mlp.trained = true;
  mlp.epochs = epochs; mlp.trainCount = train.length; mlp.testCount = test.length;
  mlp.ms = Math.round(performance.now() - t0);
  mlp.perChar = perChar;
  return { mlp, accuracy: mlp.accuracy, loss, epochs, trainCount: train.length, testCount: test.length, ms: mlp.ms };
}

/* ------------------------------------------------------- image processing */
function toCanvas(img, maxW = 900) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const s = Math.min(1, maxW / w);
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { canvas: c, ctx, W: c.width, H: c.height };
}

function thresholdPass(gray, W, H, window = 25, C = 0.12) {
  // integral image → local mean → adaptive threshold
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += gray[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row; } }
  const mask = new Uint8Array(W * H);
  const r = window >> 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    const area = (x1 - x0) * (y1 - y0);
    const sum = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
    mask[y * W + x] = gray[y * W + x] < (sum / area) * (1 - C) ? 1 : 0;
  }
  return mask;
}

function components(mask, W, H) {
  const seen = new Uint8Array(W * H); const comps = []; const stack = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!mask[i] || seen[i]) continue;
    stack.push(i); seen[i] = 1;
    let minX = x, maxX = x, minY = y, maxY = y, area = 0;
    while (stack.length) {
      const p = stack.pop(); const px = p % W, py = (p / W) | 0; area++;
      if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (mask[ni] && !seen[ni]) { seen[ni] = 1; stack.push(ni); }
      }
    }
    comps.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area });
  }
  return comps;
}

function iouOverlap(a, b) { return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h; }

/** Find the most plate-like line of glyph components. */
function findPlateLine(comps, W, H) {
  const H0 = H;
  // aspect up to 2.9 so that two touching glyphs (merged blob) still enter the line and get split later
  const cand = comps.filter(c => c.h >= 0.035 * H0 && c.h <= 0.30 * H0 && c.w >= 4 && c.w / c.h >= 0.12 && c.w / c.h <= 2.9 && c.area >= 18);
  if (cand.length < 4) return null;
  const medH = cand.map(c => c.h).sort((a, b) => a - b)[Math.floor(cand.length / 2)];
  const lines = [];
  for (const c of [...cand].sort((a, b) => a.x - b.x)) {
    const cy = c.y + c.h / 2;
    let placed = false;
    for (const line of lines) {
      if (Math.abs(line.cy - cy) < medH * 0.6 && Math.abs(line.h - c.h) < medH * 0.75) { line.items.push(c); line.cy = (line.cy * (line.items.length - 1) + cy) / line.items.length; line.h = (line.h * (line.items.length - 1) + c.h) / line.items.length; placed = true; break; }
    }
    if (!placed) lines.push({ cy, h: c.h, items: [c] });
  }
  let best = null;
  for (const line of lines) {
    // split the line where the horizontal gap is much larger than a glyph stride
    const items = line.items.sort((a, b) => a.x - b.x);
    const groups = [[items[0]]];
    for (let i = 1; i < items.length; i++) {
      const prev = items[i - 1], cur = items[i];
      const gap = cur.x - (prev.x + prev.w);
      if (gap > prev.h * 1.4) groups.push([cur]); else groups[groups.length - 1].push(cur);
    }
    for (const g of groups) {
      if (g.length < 5) continue;
      const hs = g.map(c => c.h).sort((a, b) => a - b);
      const h = hs[Math.floor(hs.length / 2)];
      const consistent = g.filter(c => Math.abs(c.h - h) < h * 0.35).length / g.length;
      const score = g.length * 2 + consistent * 3 - (g.length > 10 ? 4 : 0);
      if (!best || score > best.score) best = { items: g, score, h };
    }
  }
  return best;
}

/**
 * Recognise a plate in an image element / canvas.
 * @returns {plate, confidence, glyphs, debug} or {plate:null, reason}
 */
export function recognizePlate(img, mlp, opts = {}) {
  const { W, H, ctx } = toCanvas(img, opts.maxW || 900);
  const data = ctx.getImageData(0, 0, W, H).data;
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = (data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11) / 255;

  const win = opts.window || Math.max(15, Math.round(H / 7)) | 1;
  const C = opts.C ?? 0.06;
  let best = null;
  for (const mode of ['dark', 'light']) {
    // `t` is the polarity fed to the threshold (low = ink); `g` is the crop polarity (ink = 1), same as training glyphs
    const tImg = mode === 'dark' ? gray : gray.map(v => 1 - v);
    const g = mode === 'dark' ? gray.map(v => 1 - v) : gray;
    const mask = thresholdPass(tImg, W, H, win, C);
    const comps = components(mask, W, H);
    const line = findPlateLine(comps, W, H);
    if (!line) continue;
    if (!best || line.items.length > best.line.items.length) best = { line, comps, mode, g, mask };
  }
  if (opts.debug) return { best, W, H };
  if (!best) return { plate: null, reason: 'No plate-like text line found', debug: {} };
  const { line, comps, mode, g, mask } = best;
  // keep glyph-sized components (drop dashes: much shorter than the median)
  let items = line.items.filter(c => c.h > line.h * 0.55).sort((a, b) => a.x - b.x);
  // two glyphs may touch after thresholding → split wide blobs at their thinnest column
  const split = [];
  for (const c of items) {
    const aspect = c.w / c.h;
    if (aspect > 1.35 && aspect < 2.9) {
      const col = new Int32Array(c.w);
      for (let x = 0; x < c.w; x++) { let n = 0; for (let y = 0; y < c.h; y++) if (mask[(c.y + y) * W + c.x + x]) n++; col[x] = n; }
      const lo = Math.floor(c.w * 0.33), hi = Math.ceil(c.w * 0.67);
      let cx = Math.floor(c.w / 2), bestV = Infinity;
      for (let x = lo; x < hi; x++) if (col[x] < bestV) { bestV = col[x]; cx = x; }
      if (cx > 4 && cx < c.w - 4) {
        split.push({ x: c.x, y: c.y, w: cx, h: c.h, area: 0 }, { x: c.x + cx, y: c.y, w: c.w - cx, h: c.h, area: 0 });
        continue;
      }
    }
    split.push(c);
  }
  items = split.sort((a, b) => a.x - b.x);
  const chosen = items.slice(0, 9);
  const glyphs = [];
  for (const c of chosen) {
    const pad = 1;
    const x0 = Math.max(0, c.x - pad), y0 = Math.max(0, c.y - pad), x1 = Math.min(W, c.x + c.w + pad), y1 = Math.min(H, c.y + c.h + pad);
    const cw = x1 - x0, ch = y1 - y0;
    const crop = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = g[(y0 + y) * W + x0 + x];
    const x = normalizeGlyph(crop, cw, ch);
    const p = mlp.predict(x);
    glyphs.push({ ch: p.label, confidence: +p.confidence.toFixed(3), box: { x: c.x, y: c.y, w: c.w, h: c.h }, probs: Array.from(p.probs).map((v, i) => ({ ch: CHARS[i], p: +v.toFixed(3) })).sort((a, b) => b.p - a.p).slice(0, 3) });
  }
  if (glyphs.length < 5) return { plate: null, reason: `Only ${glyphs.length} glyphs segmented`, glyphs, debug: { components: comps.length, mode } };
  const labels = glyphs.map(g => g.ch);
  let plate = labels.join('');
  if (labels.length === 7) plate = `${labels.slice(0, 2).join('')}-${labels.slice(2, 5).join('')}-${labels.slice(5).join('')}`;
  else if (labels.length === 8) plate = `${labels.slice(0, 2).join('')}-${labels.slice(2, 5).join('')}-${labels.slice(5, 7).join('')}`;
  else plate = `${labels.slice(0, 2).join('')}-${labels.slice(2, 5).join('')}-${labels.slice(5).join('')}`;
  // confidence: geometric mean of per-glyph probabilities, damped for unexpected glyph counts
  const logMean = glyphs.reduce((a, gg) => a + Math.log(Math.max(1e-4, gg.confidence)), 0) / glyphs.length;
  let confidence = Math.exp(logMean);
  if (glyphs.length !== 7) confidence *= 0.82;
  return {
    plate, confidence: +Math.min(0.999, confidence).toFixed(3), glyphs,
    debug: { mode, components: comps.length, glyphs: glyphs.length, image: { W, H }, boxes: chosen.map(c => `${c.x},${c.y},${c.w}x${c.h}`) },
  };
}

/* -------------------------------------------------- sample plate generator */
export function generatePlateSample(canvas, plate = 'AA-123-BB', seed = 5) {
  const r = rng(seed);
  const W = canvas.width = 720, H = canvas.height = 420;
  const ctx = canvas.getContext('2d');
  // asphalt backdrop
  const bg = ctx.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#4b5563'); bg.addColorStop(1, '#1f2937');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 2600; i++) { ctx.fillStyle = `rgba(${r() * 255 | 0},${r() * 255 | 0},${r() * 255 | 0},.06)`; ctx.fillRect(r() * W, r() * H, 2, 2); }
  // car body hint
  ctx.fillStyle = '#0f172a'; ctx.beginPath(); ctx.roundRect(70, 96, 580, 210, 38); ctx.fill();
  ctx.fillStyle = '#111827'; ctx.beginPath(); ctx.roundRect(120, 70, 470, 90, 30); ctx.fill();
  // plate
  const pw = 430, ph = 138, px = (W - pw) / 2, py = 150;
  ctx.save();
  ctx.translate(px + pw / 2, py + ph / 2); ctx.rotate((r() - 0.5) * 0.05);
  ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
  ctx.fillStyle = '#f8fafc'; ctx.beginPath(); ctx.roundRect(-pw / 2, -ph / 2, pw, ph, 12); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#111827'; ctx.lineWidth = 7; ctx.beginPath(); ctx.roundRect(-pw / 2 + 5, -ph / 2 + 5, pw - 10, ph - 10, 9); ctx.stroke();
  ctx.fillStyle = '#0b1020'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  let fs = 92;
  do { ctx.font = `800 ${fs}px "Arial Black", Arial, sans-serif`; fs -= 2; } while (ctx.measureText(plate).width > pw - 56 && fs > 24);
  ctx.fillText(plate, 0, 4);
  // wear
  for (let i = 0; i < 900; i++) { ctx.fillStyle = `rgba(15,23,42,${r() * 0.13})`; ctx.fillRect(-pw / 2 + r() * pw, -ph / 2 + r() * ph, 2, 2); }
  ctx.restore();
  // overall noise
  for (let i = 0; i < 1800; i++) { ctx.fillStyle = `rgba(255,255,255,${r() * 0.05})`; ctx.fillRect(r() * W, r() * H, 2, 2); }
  return canvas;
}


/** Accuracy of a trained model on glyphs rendered in the plate typeface (Arial Black), separated from the training fonts. */
export function evaluatePlateStyle(mlp) {
  const r = rng(777);
  let ok = 0, n = 0; const wrong = [];
  for (const ch of CHARS) {
    for (let k = 0; k < 3; k++) {
      const c = document.createElement('canvas'); c.width = 64; c.height = 64;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#f4f4f4'; ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = '#0b1020'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.font = '800 46px "Arial Black", Arial, sans-serif';
      ctx.save(); ctx.translate(32 + (r() - 0.5) * 3, 50); ctx.rotate((r() - 0.5) * 0.05); ctx.fillText(ch, 0, 0); ctx.restore();
      const d = ctx.getImageData(0, 0, 64, 64).data;
      let minX = 64, maxX = -1, minY = 64, maxY = -1; const g = new Float32Array(64 * 64);
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4;
        const v = Math.min(1, Math.max(0, 1 - ((d[i] + d[i + 1] + d[i + 2]) / 3) / 255));
        g[y * 64 + x] = v;
        if (v > 0.35) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      }
      const w = maxX - minX + 1, h = maxY - minY + 1;
      const crop = new Float32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) crop[y * w + x] = g[(minY + y) * 64 + minX + x];
      const p = mlp.predict(normalizeGlyph(crop, w, h));
      n++; if (p.label === ch) ok++; else wrong.push(ch + '→' + p.label + '(' + p.confidence.toFixed(2) + ')');
    }
  }
  return { accuracy: ok / n, total: n, wrong };
}
