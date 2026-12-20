"use strict";

// Deterministic synthetic images that reach every branch of the image classifier.
function corpus(count) {
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const hsl = (h, s, l) => {
    const f = (n) => {
      const k = (n + h * 12) % 12;
      return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
  };
  const out = [];
  for (let n = 0; n < count; n++) {
    const kind = n % 10;
    const w = n % 37 === 0 ? int(1, 3) : int(8, 96);
    const h = n % 41 === 0 ? int(1, 3) : int(8, 72);
    const d = new Uint8ClampedArray(w * h * 4);
    const bg = pick([[255, 255, 255, 255], [255, 255, 255, 255], [0, 0, 0, 0], [250, 248, 240, 255], [20, 20, 20, 255], [...hsl(rnd(), 0.6, 0.85), 255], [...hsl(rnd(), 0.7, 0.5), 255]]);
    const hue = rnd();
    const colors = Array.from({ length: int(1, 8) }, (_, i) => [...hsl((hue + (kind === 5 ? rnd() : i * 0.02)) % 1, 0.5 + rnd() * 0.5, 0.25 + rnd() * 0.4), 255]);
    const ink = pick([[0, 0, 0, 255], [0, 0, 0, 255], [40, 40, 40, 255], [90, 90, 90, 255], [255, 255, 255, 255]]);
    const period = int(4, 20);
    const levels = int(2, 12);
    const fuzz = rnd() < 0.25 ? int(1, 40) : 0;
    const blur = rnd() < 0.3;
    const at = (x, y) => {
      const bar = y > h * 0.15 && y < h * 0.85 && x % period < period / 2;
      if (kind === 0) return [int(0, 255), int(0, 255), int(0, 255), 255];
      if (kind === 1) return Array(3).fill(int(0, 255)).concat(255);
      if (kind === 2) return [(x * 255) / w + int(0, 20), (y * 255) / h + int(0, 20), 128 + 60 * Math.sin(x / 9), 255];
      if (kind === 3) return bar ? ink : bg;
      if (kind === 4) return bar ? colors[0] : bg;
      if (kind === 5) return bar ? colors[Math.floor(x / period) % colors.length] : bg;
      if (kind === 6) return bar ? [ink[0], ink[1], ink[2], int(0, 255)] : bg;
      if (kind === 7) return [...colors[(x + y) % colors.length].slice(0, 3), int(0, 255)];
      if (kind === 8) return [x, y, x + y].map((v) => (Math.floor(((v * levels) / (w + h)) % levels) * 255) / (levels - 1)).concat(255);
      return bar ? [...hsl(hue, 0.8, 0.45), 255] : [...hsl((hue + 0.5) % 1, 0.3, 0.9), 255];
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let px = at(x, y);
        if (blur && x + 1 < w) px = px.map((v, i) => (v + at(x + 1, y)[i]) / 2);
        if (fuzz && px[3]) px = [px[0] + int(-fuzz, fuzz), px[1] + int(-fuzz, fuzz), px[2] + int(-fuzz, fuzz), px[3]];
        d.set(px, 4 * (y * w + x));
      }
    }
    out.push({ data: d, w, h });
  }
  return out;
}

module.exports = { corpus };
