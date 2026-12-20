(function (root) {
  "use strict";

  const UNCHANGED = 0;
  const SIMPLE_INVERT = 1;
  const COLOR_PRESERVING_INVERT = 2;
  const NEUTRALIZE = 3;
  const SAMPLE_SIDE = 300;

  const bin = (v, k) => Math.min(Math.floor(Math.max(v, 0) * k), k - 1);

  function peak3(h) {
    let sum = 0;
    let p = 0;
    for (let i = 0; i < h.length; i++) {
      sum += h[i];
      if (h[i] > h[p]) p = i;
    }
    if (!sum) return 0;
    return ((p > 0 ? h[p - 1] : 0) + h[p] + (p < h.length - 1 ? h[p + 1] : 0)) / sum;
  }

  let cap = 0;
  let R, G, B, Y, Cm, grayMask, flatChroma;

  function reserve(n) {
    if (n <= cap) return;
    cap = n;
    R = new Float32Array(n);
    G = new Float32Array(n);
    B = new Float32Array(n);
    Y = new Float32Array(n);
    Cm = new Float32Array(n);
    grayMask = new Uint8Array(n);
    flatChroma = new Uint8Array(n);
  }

  // Port of WebCore's ImageInversionClassifier::classify (see README); each statistic is computed only when a decision needs it.
  function classifyPixels(rgba, w, h) {
    const N = w * h;
    if (!N) return UNCHANGED;
    reserve(N);
    const histR = new Float64Array(64), histG = new Float64Array(64), histB = new Float64Array(64);
    const darkHist = new Float64Array(64), lightHist = new Float64Array(64);
    let transparent = 0, gray = 0, dark = 0, light = 0, veryDark = 0, veryLight = 0;
    let Sc = 0, SR = 0, SG = 0, SB = 0;

    for (let i = 0, o = 0; i < N; i++, o += 4) {
      const a = rgba[o + 3];
      let r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
      if (a !== 255) {
        r = Math.min(255, Math.round((r * a) / 255) + 255 - a);
        g = Math.min(255, Math.round((g * a) / 255) + 255 - a);
        b = Math.min(255, Math.round((b * a) / 255) + 255 - a);
        if (a / 255 <= 0.1) transparent++;
      }
      r /= 255; g /= 255; b /= 255;
      R[i] = r; G[i] = g; B[i] = b;
      histR[r === 1 ? 63 : (r * 64) | 0]++;
      histG[g === 1 ? 63 : (g * 64) | 0]++;
      histB[b === 1 ? 63 : (b * 64) | 0]++;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      Y[i] = y;
      let max = r > g ? r : g;
      if (b > max) max = b;
      let min = r < g ? r : g;
      if (b < min) min = b;
      const C = max - min;
      Cm[i] = C;
      if (C <= 0.12) {
        grayMask[i] = 1;
        gray++;
        if (y <= 0.2) {
          dark++; darkHist[bin(y, 64)]++;
          if (y <= 0.05) veryDark++;
        } else if (y >= 0.85) {
          light++; lightHist[bin(y, 64)]++;
          if (y >= 0.95) veryLight++;
        }
      } else {
        grayMask[i] = 0;
        Sc += C; SR += C * r; SG += C * g; SB += C * b;
      }
    }
    const A = gray / N, D = dark / N, L = light / N, T = transparent / N, Cf = 1 - A;

    const present = (n) => n > 0 && n >= 0.005 * N;
    let X = 1, P = 1;
    if (present(dark)) (X = Math.min(X, veryDark / dark)), (P = Math.min(P, peak3(darkHist)));
    if (present(light)) (X = Math.min(X, veryLight / light)), (P = Math.min(P, peak3(lightHist)));
    X = Math.min(X, 1);

    let flat = null;
    const flatStats = () => {
      if (flat) return flat;
      const flatHist = new Float64Array(32);
      let flatCount = 0, flatExtreme = 0;
      for (let yy = 0; yy < h; yy++) {
        for (let xx = 0; xx < w; xx++) {
          const i = yy * w + xx;
          if (!grayMask[i]) continue;
          const y = Y[i];
          if (xx > 0 && !(Math.abs(Y[i - 1] - y) <= 0.25)) continue;
          if (xx < w - 1 && !(Math.abs(Y[i + 1] - y) <= 0.25)) continue;
          if (yy > 0 && !(Math.abs(Y[i - w] - y) <= 0.25)) continue;
          if (yy < h - 1 && !(Math.abs(Y[i + w] - y) <= 0.25)) continue;
          flatHist[bin(y, 32)]++;
          flatCount++;
          if (y <= 0.2 || y >= 0.85) flatExtreme++;
        }
      }
      if (flatCount < 0.1 * N) {
        flatHist.fill(0);
        flatCount = 0;
        flatExtreme = 0;
        for (let i = 0; i < N; i++) {
          if (!grayMask[i]) continue;
          const y = Y[i];
          flatHist[bin(y, 32)]++;
          flatCount++;
          if (y <= 0.2 || y >= 0.85) flatExtreme++;
        }
      }
      flat = { share: 0, top2: 0 };
      if (flatCount) {
        const sorted = [...flatHist].sort((p, q) => q - p);
        flat.share = flatExtreme / flatCount;
        flat.top2 = (sorted[0] + sorted[1]) / flatCount;
      }
      return flat;
    };

    if (A >= 0.98 && !(T < 0.1 && L < D) && Math.min(L, D) >= 0.005 && !(X < 0.7 && P < 0.85) && flatStats().share >= 0.95 && flatStats().top2 >= 0.92) return SIMPLE_INVERT;

    const chromaticCount = N - gray;
    const b16 = (v) => (v === 1 ? 15 : (v * 16) | 0);
    const idx4096 = (i) => (b16(R[i]) << 8) | (b16(G[i]) << 4) | b16(B[i]);
    const center = (k) => [((k >> 8) + 0.5) / 16, (((k >> 4) & 15) + 0.5) / 16, ((k & 15) + 0.5) / 16];
    const d2 = (i, c) => (R[i] - c[0]) ** 2 + (G[i] - c[1]) ** 2 + (B[i] - c[2]) ** 2;

    const clusterBackground = () => {
      if (chromaticCount <= 0) return false;
      const counts = new Uint32Array(4096);
      for (let i = 0; i < N; i++) {
        if (grayMask[i]) continue;
        const r = R[i], g = G[i], b = B[i];
        counts[((r === 1 ? 15 : (r * 16) | 0) << 8) | ((g === 1 ? 15 : (g * 16) | 0) << 4) | (b === 1 ? 15 : (b * 16) | 0)]++;
      }
      let best = 0;
      for (let q = 1; q < 4096; q++) if (counts[q] > counts[best]) best = q;
      const [c0, c1, c2] = center(best);
      const clusterHist = new Float64Array(64);
      let cluster = 0;
      for (let i = 0; i < N; i++) {
        if (grayMask[i] || !((R[i] - c0) ** 2 + (G[i] - c1) ** 2 + (B[i] - c2) ** 2 <= 0.04)) continue;
        cluster++;
        clusterHist[bin(Y[i], 64)]++;
      }
      if (!cluster) return false;
      let arg = 0;
      for (let q = 1; q < 64; q++) if (clusterHist[q] > clusterHist[arg]) arg = q;
      return cluster / N >= 0.5309 && peak3(clusterHist) >= 0.9 && (arg + 0.5) / 64 > 0.2;
    };
    const bgOK = Math.max(L, D) >= 0.5309 ? L >= D || T >= 0.1 : clusterBackground();
    if (!bgOK) return UNCHANGED;

    let E = 0, K = 0, S8 = Infinity;
    for (const hist of [histR, histG, histB]) {
      const p = [...hist].map((v) => v / N);
      const occ = p.filter((v) => v >= 0.005).length;
      const H = -p.reduce((s, v) => (v > 0 ? s + v * Math.log2(v) : s), 0);
      const top8 = p.sort((x, y) => y - x).slice(0, 8).reduce((s, v) => s + v, 0);
      E = Math.max(E, H / 6);
      K = Math.max(K, occ);
      S8 = Math.min(S8, top8);
    }
    if (S8 > 1) return UNCHANGED;

    let Hc = -1;
    const hueCoherence = () => {
      if (Hc >= 0) return Hc;
      if (!Sc) return (Hc = 0);
      let Scos = 0, Ssin = 0;
      for (let i = 0, o = 0; i < N; i++, o += 4) {
        if (grayMask[i]) continue;
        const a = rgba[o + 3];
        let r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
        if (a !== 255) {
          r = Math.min(255, Math.round((r * a) / 255) + 255 - a);
          g = Math.min(255, Math.round((g * a) / 255) + 255 - a);
          b = Math.min(255, Math.round((b * a) / 255) + 255 - a);
        }
        r /= 255; g /= 255; b /= 255;
        let max = r > g ? r : g;
        if (b > max) max = b;
        let min = r < g ? r : g;
        if (b < min) min = b;
        const C = max - min;
        let hp;
        if (max === r) hp = (g - b) / C;
        else if (max === g) hp = (b - r) / C + 2;
        else hp = (r - g) / C + 4;
        const theta = (hp * Math.PI) / 3;
        Scos += C * Math.cos(theta);
        Ssin += C * Math.sin(theta);
      }
      return (Hc = Math.hypot(Scos, Ssin) / Sc);
    };
    const nearMean = () => {
      if (!Sc) return false;
      const m = [SR / Sc, SG / Sc, SB / Sc];
      let near = 0;
      for (let i = 0; i < N; i++) if (!grayMask[i] && d2(i, m) <= 0.04) near += Cm[i];
      return near / Sc >= 0.91;
    };
    const blockRange = () => {
      const Bs = Math.max(4, Math.min(w, h) >> 3);
      const means = [];
      for (let by = 0; by < h; by += Bs) {
        for (let bx = 0; bx < w; bx += Bs) {
          let n = 0, s = 0;
          for (let yy = by; yy < Math.min(by + Bs, h); yy++) {
            for (let xx = bx; xx < Math.min(bx + Bs, w); xx++) {
              const i = yy * w + xx;
              if (!grayMask[i]) (n++, (s += Y[i]));
            }
          }
          if (n && n >= 0.52 * Bs * Bs) means.push(s / n);
        }
      }
      return means.length >= 6 && Math.max(...means) - Math.min(...means) > 0.05;
    };

    const tight = S8 >= 0.9196 && K <= 16 && E <= 0.55;
    if ((tight || (S8 >= 0.78 && K <= 26 && E <= 0.62 && Cf >= 0.15)) && Cf >= 0.02 && L + D + Cf >= 0.9 && X >= 0.97 && hueCoherence() >= 0.9 && nearMean() && !blockRange()) return COLOR_PRESERVING_INVERT;
    if (!tight) return UNCHANGED;
    if (Cf < 0.04 || L + D + Cf < 0.9 || hueCoherence() < 0.35) return UNCHANGED;

    const same = (i, j) => !grayMask[j] && Math.abs(R[j] - R[i]) + Math.abs(G[j] - G[i]) + Math.abs(B[j] - B[i]) <= 0.12;
    let flatChromaCount = 0;
    flatChroma.fill(0, 0, N);
    for (let yy = 1; yy < h - 1; yy++) {
      for (let xx = 1; xx < w - 1; xx++) {
        const i = yy * w + xx;
        if (grayMask[i]) continue;
        if (same(i, i - 1) && same(i, i + 1) && same(i, i - w) && same(i, i + w)) (flatChroma[i] = 1), flatChromaCount++;
      }
    }
    if (!(chromaticCount > 0 && flatChromaCount / chromaticCount >= 0.2165)) return UNCHANGED;
    if (!(flatStats().top2 >= 0.92)) return UNCHANGED;

    let k = 0, PC = false;
    const palHist = new Float64Array(4096);
    let palTotal = 0;
    for (let i = 0; i < N; i++) if (flatChroma[i]) (palHist[idx4096(i)] += Cm[i]), (palTotal += Cm[i]);
    if (palTotal > 0) {
      const bins = [];
      for (let q = 0; q < 4096; q++) if (palHist[q] > 0) bins.push(q);
      bins.sort((p, q) => palHist[q] - palHist[p] || p - q);
      const palette = [];
      for (const q of bins) {
        const c = center(q);
        if (palette.some((e) => Math.hypot(e[0] - c[0], e[1] - c[1], e[2] - c[2]) <= 0.2)) continue;
        palette.push(c);
        if (palette.length === 8) break;
      }
      const assigned = new Float64Array(palette.length);
      for (let i = 0; i < N; i++) {
        if (!flatChroma[i]) continue;
        const e = palette.findIndex((c) => d2(i, c) <= 0.04);
        if (e >= 0) assigned[e] += Cm[i];
      }
      let cum = 0;
      k = palette.length;
      for (let e = 0; e < palette.length; e++) {
        cum += assigned[e];
        if (cum / palTotal >= 0.9) {
          k = e + 1;
          break;
        }
      }
      PC = assigned.reduce((s, v) => s + v, 0) / palTotal >= 0.95;
    }
    const kb = k + (Math.min(L, D) >= 0.1 ? 1 : 0);
    return kb >= 2 && kb <= 6 && PC ? COLOR_PRESERVING_INVERT : UNCHANGED;
  }

  // Matrices from colorMatrixForImageInversion: invert, and invert with a 180deg hue rotation.
  const SIMPLE = [[-1, 0, 0, 0, 1], [0, -1, 0, 0, 1], [0, 0, -1, 0, 1], [0, 0, 0, 1, 0]];
  const PRESERVING = [[0.574, -1.43, -0.144, 0, 1], [-0.426, -0.43, -0.144, 0, 1], [-0.426, -1.43, 0.856, 0, 1], [0, 0, 0, 1, 0]];

  function matrixFor(kind) {
    if (kind === SIMPLE_INVERT) return SIMPLE;
    if (kind === COLOR_PRESERVING_INVERT) return PRESERVING;
    if (kind === NEUTRALIZE) return "neutralize";
    return null;
  }

  const to8 = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));

  // No allocation per pixel: matrix rows sit in locals, neutralized colours are memoised as packed ints.
  function applyColorMatrix(data, m, strength, whitePoint) {
    const n = data.length;
    if (m === "neutralize") {
      const neutralize = root.ADMColor.neutralize;
      const seen = new Map();
      for (let i = 0; i < n; i += 4) {
        if (!data[i + 3]) continue;
        const rgb = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        let px = seen.get(rgb);
        if (px === undefined) {
          const out = neutralize([data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, data[i + 3] / 255], strength, whitePoint);
          seen.set(rgb, (px = (to8(out[0]) << 16) | (to8(out[1]) << 8) | to8(out[2])));
        }
        data[i] = px >> 16;
        data[i + 1] = (px >> 8) & 255;
        data[i + 2] = px & 255;
      }
      return data;
    }
    const [ra, rb, rc] = m;
    const a0 = ra[0], a1 = ra[1], a2 = ra[2], a3 = ra[3], a4 = ra[4];
    const b0 = rb[0], b1 = rb[1], b2 = rb[2], b3 = rb[3], b4 = rb[4];
    const c0 = rc[0], c1 = rc[1], c2 = rc[2], c3 = rc[3], c4 = rc[4];
    for (let i = 0; i < n; i += 4) {
      const alpha = data[i + 3];
      if (!alpha) continue;
      const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255, a = alpha / 255;
      let v = a0 * r + a1 * g + a2 * b + a3 * a + a4;
      data[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
      v = b0 * r + b1 * g + b2 * b + b3 * a + b4;
      data[i + 1] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
      v = c0 * r + c1 * g + c2 * b + c3 * a + c4;
      data[i + 2] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
    }
    return data;
  }

  const CSS_FILTER = { 1: "invert(1)", 2: "invert(1) hue-rotate(180deg)" };

  root.ADMClassify = { UNCHANGED, SIMPLE_INVERT, COLOR_PRESERVING_INVERT, NEUTRALIZE, SAMPLE_SIDE, classifyPixels, matrixFor, applyColorMatrix, CSS_FILTER, peak3 };
  if (typeof module !== "undefined") module.exports = root.ADMClassify;
})(typeof globalThis !== "undefined" ? globalThis : this);
