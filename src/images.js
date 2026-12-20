(function (root) {
  "use strict";

  const K = root.ADMClassify;
  const C = root.ADMColor;
  const loads = new Map();
  const results = new Map();
  const outputs = new Map();
  const MAX_ENTRIES = 300;
  const MAX_PIXELS = 1024 * 1024;

  function remember(map, key, value) {
    if (map.size >= MAX_ENTRIES) map.delete(map.keys().next().value);
    map.set(key, value);
    return value;
  }

  // Pixels come from images the page already loaded; Firefox lets content scripts read them back.
  function load(url) {
    if (!loads.has(url)) {
      remember(loads, url, new Promise((resolve, reject) => {
        const img = new Image();
        img.decoding = "async";
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("load failed"));
        img.src = url;
      }));
    }
    return loads.get(url);
  }

  // Pixel work runs one image at a time and hands the thread back after a few milliseconds.
  let queue = Promise.resolve();
  let sliceStart = 0;

  function turn() {
    const next = queue.then(async () => {
      const t = performance.now();
      if (t - sliceStart > 50) sliceStart = t;
      else if (t - sliceStart > 6) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        sliceStart = performance.now();
      }
    });
    queue = next;
    return next;
  }

  function size(img, fallback) {
    const w = img.naturalWidth || (fallback && fallback.width) || 300;
    const h = img.naturalHeight || (fallback && fallback.height) || 150;
    return { width: Math.round(w), height: Math.round(h) };
  }

  function pixels(img, nat, rect, maxSide) {
    const sx = rect ? Math.max(0, rect.x) : 0;
    const sy = rect ? Math.max(0, rect.y) : 0;
    const sw = rect ? Math.min(rect.w, nat.width - sx) : nat.width;
    const sh = rect ? Math.min(rect.h, nat.height - sy) : nat.height;
    if (sw <= 0 || sh <= 0) return null;
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    if (rect) {
      const fx = img.naturalWidth ? img.naturalWidth / nat.width : 1;
      const fy = img.naturalHeight ? img.naturalHeight / nat.height : 1;
      ctx.drawImage(img, sx * fx, sy * fy, sw * fx, sh * fy, 0, 0, w, h);
    } else ctx.drawImage(img, 0, 0, w, h);
    return { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
  }

  function svgColorful(px) {
    const counts = new Map();
    let opaque = 0;
    const d = px.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 230) continue;
      opaque++;
      if (C.oklchChroma([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, 1]) < 0.05) continue;
      const key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const min = Math.max(4, 0.005 * opaque);
    let distinct = 0;
    for (const n of counts.values()) if (n >= min) distinct++;
    return distinct > 3;
  }

  function classify(url, { element, rect, svg, fallback } = {}) {
    const key = `${url}|${rect ? [rect.x, rect.y, rect.w, rect.h].join(",") : ""}`;
    if (results.has(key)) return results.get(key);
    const job = (async () => {
      const img = element && element.complete && element.naturalWidth ? element : await load(url);
      await turn();
      const nat = size(img, fallback);
      const px = pixels(img, nat, rect, K.SAMPLE_SIDE);
      return {
        kind: px ? K.classifyPixels(px.data, px.width, px.height) : 0,
        width: nat.width,
        height: nat.height,
        svg: !!svg,
        colorful: !!svg && !!px && svgColorful(px),
        opaque: !!svg && !!px && px.data.every((v, i) => i % 4 !== 3 || v === 255),
      };
    })().catch(() => ({ kind: 0, error: true }));
    return remember(results, key, job);
  }

  function transformed(url, kind, settings, svg, wanted) {
    const dpr = Math.max(1, root.devicePixelRatio || 1);
    const key = `${kind}|${settings.strength}|${settings.whitePoint}|${wanted || ""}|${url}`;
    if (outputs.has(key)) return outputs.get(key);
    const job = (async () => {
      const img = await load(url);
      await turn();
      const nat = size(img);
      const scale = svg ? Math.min(4, Math.max(1, (wanted || 1) * dpr)) : 1;
      const w = Math.round(nat.width * scale);
      const h = Math.round(nat.height * scale);
      if (w * h > MAX_PIXELS) return null;
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      K.applyColorMatrix(data.data, K.matrixFor(kind), settings.strength, settings.whitePoint);
      const clean = new OffscreenCanvas(w, h);
      clean.getContext("2d").putImageData(data, 0, 0);
      const blob = await clean.convertToBlob({ type: "image/png" });
      const dataUrl = await new Promise((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => resolve(null);
        r.readAsDataURL(blob);
      });
      if (!dataUrl) return null;
      return scale > 1 ? `image-set(url("${dataUrl}") ${scale}x)` : `url("${dataUrl}")`;
    })().catch(() => null);
    return remember(outputs, key, job);
  }

  root.ADMImages = { classify, transformed, svgColorful };
})(typeof globalThis !== "undefined" ? globalThis : this);
