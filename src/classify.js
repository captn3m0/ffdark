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

  // Port of the decision tree recovered from WebCore's ImageInversionClassifier::classify (see README).
  function classifyPixels(rgba, w, h) {
    const N = w * h;
    if (!N) return UNCHANGED;
    const R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N), Y = new Float32Array(N), Cm = new Float32Array(N);
    const grayMask = new Uint8Array(N);
    const histR = new Float64Array(64), histG = new Float64Array(64), histB = new Float64Array(64);
    const darkHist = new Float64Array(64), lightHist = new Float64Array(64);
    let transparent = 0, gray = 0, dark = 0, light = 0, veryDark = 0, veryLight = 0;
    let Sc = 0, Scos = 0, Ssin = 0, SR = 0, SG = 0, SB = 0;

    for (let i = 0; i < N; i++) {
      const a = rgba[4 * i + 3];
      const flat = (c) => (a === 255 ? c : Math.min(255, Math.round((c * a) / 255) + 255 - a)) / 255;
      const r = flat(rgba[4 * i]), g = flat(rgba[4 * i + 1]), b = flat(rgba[4 * i + 2]);
      R[i] = r; G[i] = g; B[i] = b;
      histR[bin(r, 64)]++; histG[bin(g, 64)]++; histB[bin(b, 64)]++;
      if (a / 255 <= 0.1) transparent++;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      Y[i] = y;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const C = max - min;
      Cm[i] = C;
      if (C <= 0.12) {
        grayMask[i] = 1;
        gray++;
        const yb = bin(y, 64);
        if (y <= 0.2) {
          dark++; darkHist[yb]++;
          if (y <= 0.05) veryDark++;
        } else if (y >= 0.85) {
          light++; lightHist[yb]++;
          if (y >= 0.95) veryLight++;
        }
      } else {
        let hp;
        if (max === r) hp = (g - b) / C;
        else if (max === g) hp = (b - r) / C + 2;
        else hp = (r - g) / C + 4;
        const theta = (hp * Math.PI) / 3;
        Sc += C; Scos += C * Math.cos(theta); Ssin += C * Math.sin(theta);
        SR += C * r; SG += C * g; SB += C * b;
      }
    }
    const A = gray / N, D = dark / N, L = light / N, T = transparent / N, Cf = 1 - A;

    const present = (n) => n > 0 && n >= 0.005 * N;
    let X = 1, P = 1;
    if (present(dark)) (X = Math.min(X, veryDark / dark)), (P = Math.min(P, peak3(darkHist)));
    if (present(light)) (X = Math.min(X, veryLight / light)), (P = Math.min(P, peak3(lightHist)));
    X = Math.min(X, 1);

    const flatHist = new Float64Array(32);
    let flatCount = 0, flatExtreme = 0;
    const addFlat = (y) => {
      flatHist[bin(y, 32)]++;
      flatCount++;
      if (y <= 0.2 || y >= 0.85) flatExtreme++;
    };
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx;
        if (!grayMask[i]) continue;
        const y = Y[i];
        const near = (j) => Math.abs(Y[j] - y) <= 0.25;
        if ((xx > 0 && !near(i - 1)) || (xx < w - 1 && !near(i + 1)) || (yy > 0 && !near(i - w)) || (yy < h - 1 && !near(i + w))) continue;
        addFlat(y);
      }
    }
    if (flatCount < 0.1 * N) {
      flatHist.fill(0);
      flatCount = 0;
      flatExtreme = 0;
      for (let i = 0; i < N; i++) if (grayMask[i]) addFlat(Y[i]);
    }
    let flatExtremeShare = 0, flatTop2 = 0;
    if (flatCount) {
      const sorted = [...flatHist].sort((p, q) => q - p);
      flatExtremeShare = flatExtreme / flatCount;
      flatTop2 = (sorted[0] + sorted[1]) / flatCount;
    }

    if (A >= 0.98 && !(T < 0.1 && L < D) && flatExtremeShare >= 0.95 && flatTop2 >= 0.92 && Math.min(L, D) >= 0.005 && !(X < 0.7 && P < 0.85)) return SIMPLE_INVERT;

    const chromaticCount = N - gray;
    const flatChroma = new Uint8Array(N);
    let flatChromaCount = 0;
    for (let yy = 1; yy < h - 1; yy++) {
      for (let xx = 1; xx < w - 1; xx++) {
        const i = yy * w + xx;
        if (grayMask[i]) continue;
        const ok = (j) => !grayMask[j] && Math.abs(R[j] - R[i]) + Math.abs(G[j] - G[i]) + Math.abs(B[j] - B[i]) <= 0.12;
        if (ok(i - 1) && ok(i + 1) && ok(i - w) && ok(i + w)) (flatChroma[i] = 1), flatChromaCount++;
      }
    }
    const FC = chromaticCount > 0 && flatChromaCount / chromaticCount >= 0.2165;

    const idx4096 = (i) => (bin(R[i], 16) << 8) | (bin(G[i], 16) << 4) | bin(B[i], 16);
    const center = (k) => [((k >> 8) + 0.5) / 16, (((k >> 4) & 15) + 0.5) / 16, ((k & 15) + 0.5) / 16];
    const d2 = (i, c) => (R[i] - c[0]) ** 2 + (G[i] - c[1]) ** 2 + (B[i] - c[2]) ** 2;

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

    let clusterBg = false;
    if (chromaticCount > 0) {
      const counts = new Uint32Array(4096);
      for (let i = 0; i < N; i++) if (!grayMask[i]) counts[idx4096(i)]++;
      let best = 0;
      for (let q = 1; q < 4096; q++) if (counts[q] > counts[best]) best = q;
      const c = center(best);
      const clusterHist = new Float64Array(64);
      let cluster = 0;
      for (let i = 0; i < N; i++) if (!grayMask[i] && d2(i, c) <= 0.04) (cluster++, clusterHist[bin(Y[i], 64)]++);
      if (cluster) {
        let arg = 0;
        for (let q = 1; q < 64; q++) if (clusterHist[q] > clusterHist[arg]) arg = q;
        clusterBg = cluster / N >= 0.5309 && peak3(clusterHist) >= 0.9 && (arg + 0.5) / 64 > 0.2;
      }
    }
    const bgOK = Math.max(L, D) >= 0.5309 ? L >= D || T >= 0.1 : clusterBg;
    if (!bgOK) return UNCHANGED;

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
    const BR = means.length >= 6 && Math.max(...means) - Math.min(...means) > 0.05;

    const Hc = Sc ? Math.hypot(Scos, Ssin) / Sc : 0;
    let NM = false;
    if (Sc) {
      const m = [SR / Sc, SG / Sc, SB / Sc];
      let near = 0;
      for (let i = 0; i < N; i++) if (!grayMask[i] && d2(i, m) <= 0.04) near += Cm[i];
      NM = near / Sc >= 0.91;
    }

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

    if (Cf >= 0.02 && Hc >= 0.9 && NM && L + D + Cf >= 0.9 && !BR && X >= 0.97) {
      if (S8 >= 0.9196 && K <= 16 && E <= 0.55) return COLOR_PRESERVING_INVERT;
      if (S8 >= 0.78 && K <= 26 && E <= 0.62 && Cf >= 0.15) return COLOR_PRESERVING_INVERT;
    }
    if (S8 < 0.9196 || K > 16 || E > 0.55) return UNCHANGED;
    if (Cf < 0.04 || Hc < 0.35 || L + D + Cf < 0.9) return UNCHANGED;
    const b = Math.min(L, D) >= 0.1 ? 1 : 0;
    if (k + b >= 2 && k + b <= 6 && flatTop2 >= 0.92 && PC && FC) return COLOR_PRESERVING_INVERT;
    return UNCHANGED;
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

  function applyColorMatrix(data, m, strength, whitePoint) {
    const C = root.ADMColor;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const c = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, data[i + 3] / 255];
      let out;
      if (m === "neutralize") out = C.neutralize(c, strength, whitePoint);
      else out = m.map((row) => row[0] * c[0] + row[1] * c[1] + row[2] * c[2] + row[3] * c[3] + row[4]);
      data[i] = Math.round(Math.min(1, Math.max(0, out[0])) * 255);
      data[i + 1] = Math.round(Math.min(1, Math.max(0, out[1])) * 255);
      data[i + 2] = Math.round(Math.min(1, Math.max(0, out[2])) * 255);
    }
    return data;
  }

  const CSS_FILTER = { 1: "invert(1)", 2: "invert(1) hue-rotate(180deg)" };

  root.ADMClassify = { UNCHANGED, SIMPLE_INVERT, COLOR_PRESERVING_INVERT, NEUTRALIZE, SAMPLE_SIDE, classifyPixels, matrixFor, applyColorMatrix, CSS_FILTER, peak3 };
  if (typeof module !== "undefined") module.exports = root.ADMClassify;
})(typeof globalThis !== "undefined" ? globalThis : this);
