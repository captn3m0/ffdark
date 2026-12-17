(function (root) {
  "use strict";

  const WHITE = [1, 1, 1, 1];
  const usable = (c) => !!c && c[3] > 0 && c[3] >= 0.3;

  function metaScheme(doc) {
    const meta = doc.querySelector('meta[name="color-scheme" i]');
    if (!meta) return { set: new Set(), only: false };
    const tokens = (meta.getAttribute("content") || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
    const set = new Set(tokens.filter((t) => t === "light" || t === "dark"));
    const only = tokens.includes("only");
    if (only && !set.size) set.add("light");
    return { set, only };
  }

  function parseScheme(value) {
    const v = (value || "normal").toLowerCase().trim();
    if (!v || v === "normal") return null;
    const tokens = v.split(/\s+/);
    return { set: new Set(tokens.filter((t) => t === "light" || t === "dark")), only: tokens.includes("only") };
  }

  function useDarkAppearance(cs, meta, systemDark) {
    const s = parseScheme(cs && cs.colorScheme) || meta;
    if (s.set.size === 1 && s.set.has("dark")) return true;
    return s.set.has("dark") && systemDark;
  }

  function hasLightOnly(cs, meta) {
    const s = parseScheme(cs && cs.colorScheme);
    if (s) return s.only && s.set.size === 1 && s.set.has("light");
    return meta.only && meta.set.size === 1 && meta.set.has("light");
  }

  function authoredTheme(doc, win, systemDark) {
    const meta = metaScheme(doc);
    const html = doc.documentElement;
    const body = doc.body;
    const hcs = html && win.getComputedStyle(html);
    const bcs = body && win.getComputedStyle(body);
    if (useDarkAppearance(hcs, meta, systemDark) || (bcs && bcs.display !== "none" && useDarkAppearance(bcs, meta, systemDark))) return "authored-dark";
    if (hasLightOnly(hcs, meta) || (bcs && hasLightOnly(bcs, meta))) return "authored-light-only";
    return null;
  }

  function hasBgImage(cs) {
    return /url\(/.test(cs.backgroundImage) || /gradient\(/.test(cs.backgroundImage);
  }

  function rootRenderer(doc, win) {
    const html = doc.documentElement;
    const hcs = win.getComputedStyle(html);
    const c = root.ADMColor.parse(hcs.backgroundColor);
    if ((c && c[3] > 0) || hcs.backgroundImage !== "none") return html;
    return doc.body || html;
  }

  function rootBackground(doc, win, C) {
    const r = rootRenderer(doc, win);
    const c = C.parse(win.getComputedStyle(r).backgroundColor) || [0, 0, 0, 0];
    return { color: C.over(c, WHITE), renderer: r };
  }

  function bodyPaintsOwnBackground(doc, win, rootR, C) {
    const body = doc.body;
    if (!body || rootR === body) return null;
    const cs = win.getComputedStyle(body);
    if (cs.display === "none" || cs.visibility !== "visible") return null;
    if (parseFloat(cs.opacity) < 0.3 || cs.backgroundImage !== "none") return null;
    return { el: body, color: C.parse(cs.backgroundColor) || [0, 0, 0, 0] };
  }

  function classify3(l, T) {
    return l < T ? -1 : l > 0.5 ? 1 : 0;
  }

  function verdict(s) {
    return s > 0.6 ? "dark" : s < 0.4 ? "light" : null;
  }

  // Stage 0 of PageAppearanceEstimator: root weight 4, light text share 2, dark box share 1.
  function estimateFromStyle(doc, win, T, C) {
    const rb = rootBackground(doc, win, C);
    const body = bodyPaintsOwnBackground(doc, win, rb.renderer, C);
    const rootColor = body ? C.over(body.color, rb.color) : rb.color;
    let rootDark = 0;
    let rootLight = 0;
    if (usable(rootColor)) {
      const k = classify3(C.luminance(rootColor), T);
      if (k < 0) rootDark = 1;
      else if (k > 0) rootLight = 1;
    }
    let lightChars = 0, darkChars = 0, darkBoxes = 0, lightBoxes = 0, samples = 0, pops = 0;
    const queue = [doc.documentElement];
    for (let qi = 0; qi < queue.length && samples < 300 && pops < 5000; qi++) {
      const node = queue[qi];
      pops++;
      if (node.nodeType === 3) {
        if (!/\S/.test(node.data)) continue;
        const pcs = win.getComputedStyle(node.parentElement);
        if (pcs.visibility !== "visible") continue;
        const c = C.parse(pcs.color);
        if (!usable(c)) continue;
        const l = C.luminance(c);
        if (l > 0.6) (lightChars += node.data.length), samples++;
        else if (l < 0.4) (darkChars += node.data.length), samples++;
        continue;
      }
      if (node.nodeType !== 1) continue;
      const cs = win.getComputedStyle(node);
      if (cs.display === "none") continue;
      for (const child of node.childNodes) queue.push(child);
      if (node.shadowRoot) for (const child of node.shadowRoot.childNodes) queue.push(child);
      if (cs.visibility !== "visible" || node === rb.renderer || (body && node === body.el)) continue;
      if (parseFloat(cs.opacity) < 0.3 || hasBgImage(cs)) continue;
      const c = C.parse(cs.backgroundColor);
      if (!usable(c)) continue;
      const k = classify3(C.luminance(c), T);
      if (k < 0) darkBoxes++, samples++;
      else if (k > 0) lightBoxes++, samples++;
    }
    let score = 0;
    let w = 0;
    if (rootDark + rootLight >= 1) (score += (4 * rootDark) / (rootDark + rootLight)), (w += 4);
    if (lightChars + darkChars >= 100) (score += (2 * lightChars) / (lightChars + darkChars)), (w += 2);
    if (darkBoxes + lightBoxes >= 3) (score += darkBoxes / (darkBoxes + lightBoxes)), (w += 1);
    return w ? verdict(score / w) : null;
  }

  const area = (r) => Math.max(0, r.x2 - r.x1) * Math.max(0, r.y2 - r.y1);
  const intersect = (a, b) => ({ x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), x2: Math.min(a.x2, b.x2), y2: Math.min(a.y2, b.y2) });
  const empty = (r) => r.x2 <= r.x1 || r.y2 <= r.y1;

  function subtract(r, s) {
    const i = intersect(r, s);
    if (empty(i)) return [r];
    const out = [];
    if (i.y1 > r.y1) out.push({ x1: r.x1, y1: r.y1, x2: r.x2, y2: i.y1 });
    if (i.y2 < r.y2) out.push({ x1: r.x1, y1: i.y2, x2: r.x2, y2: r.y2 });
    if (i.x1 > r.x1) out.push({ x1: r.x1, y1: i.y1, x2: i.x1, y2: i.y2 });
    if (i.x2 < r.x2) out.push({ x1: i.x2, y1: i.y1, x2: r.x2, y2: i.y2 });
    return out;
  }

  class Region {
    constructor() {
      this.rects = [];
    }
    minus(r) {
      let pieces = [r];
      for (const s of this.rects) pieces = pieces.flatMap((p) => subtract(p, s));
      return pieces;
    }
    add(r) {
      this.rects.push(...this.minus(r));
    }
    area() {
      return this.rects.reduce((a, r) => a + area(r), 0);
    }
  }

  // Stage 1: area-weighted, topmost boxes first, over up to three viewport heights.
  function estimateAfterLayout(doc, win, T, C) {
    const de = doc.documentElement;
    const VP = { x1: win.scrollX, y1: win.scrollY, x2: win.scrollX + de.clientWidth, y2: win.scrollY + de.clientHeight };
    const A = area(VP);
    if (A <= 0) return null;
    const vh = VP.y2 - VP.y1;
    const rem = Math.max(de.scrollHeight, doc.body ? doc.body.scrollHeight : 0) - VP.y1;
    const bandH = rem < vh ? vh : Math.min(3 * vh, rem);
    const BAND = { x1: VP.x1, y1: VP.y1, x2: VP.x2, y2: VP.y1 + bandH };
    const abs = (el) => {
      const b = el.getBoundingClientRect();
      return { x1: b.left + win.scrollX, y1: b.top + win.scrollY, x2: b.right + win.scrollX, y2: b.bottom + win.scrollY };
    };
    const rb = rootBackground(doc, win, C);
    let rootColor = rb.color;
    let body = bodyPaintsOwnBackground(doc, win, rb.renderer, C);
    if (body) {
      if (area(intersect(abs(body.el), VP)) >= 0.9 * A) rootColor = C.over(body.color, rootColor);
      else body = null;
    }
    const cands = [];
    const media = new Region();
    let visited = 0;
    const walker = doc.createTreeWalker(de, 5);
    for (let n = walker.currentNode; n && visited < 300; ) {
      if (n.nodeType === 3) {
        if (/\S/.test(n.data)) visited++;
        n = walker.nextNode();
        continue;
      }
      visited++;
      const cs = win.getComputedStyle(n);
      if (cs.display === "none") {
        n = walker.nextSibling() || nextAfter(walker);
        continue;
      }
      const skip = n === rb.renderer || (body && n === body.el) || cs.display === "contents";
      if (!skip && cs.visibility === "visible" && parseFloat(cs.opacity) >= 0.5) {
        const box = abs(n);
        const R = intersect(box, BAND);
        if (!empty(R)) {
          const tag = n.tagName;
          if (tag === "CANVAS" || tag === "VIDEO" || tag === "IFRAME" || tag === "EMBED" || tag === "OBJECT") {
            const V = intersect(box, VP);
            if (!empty(V) && area(V) >= 0.05 * A) media.add(V);
            cands.push({ R, opaque: true });
          } else if (tag === "IMG" || tag === "svg" || tag === "PICTURE" || tag === "INPUT" && n.type === "image") {
            cands.push({ R, opaque: true });
          } else if (hasBgImage(cs)) {
            cands.push({ R, opaque: true });
          } else {
            const c = C.parse(cs.backgroundColor);
            if (usable(c) && area(R) >= 0.01 * A) cands.push({ R, L: C.luminance(c), opaque: c[3] >= 1 });
          }
        }
      }
      n = walker.nextNode();
    }
    const covered = new Region();
    let dark = 0;
    let light = 0;
    for (let i = cands.length - 1; i >= 0; i--) {
      const cand = cands[i];
      if (cand.L !== undefined) {
        const a = covered.minus(cand.R).reduce((s, r) => s + area(r), 0);
        const k = classify3(cand.L, T);
        if (k < 0) dark += a;
        else if (k > 0) light += a;
      }
      if (cand.opaque) covered.add(cand.R);
    }
    if (usable(rootColor)) {
      const a = (VP.x2 - VP.x1) * bandH - covered.area();
      const k = classify3(C.luminance(rootColor), T);
      if (k < 0) dark += a;
      else if (k > 0) light += a;
    }
    if (media.area() / A > 0.9) return "unknown";
    if (dark + light <= 0) return null;
    return verdict(dark / (dark + light));
  }

  function nextAfter(walker) {
    while (walker.parentNode()) {
      const s = walker.nextSibling();
      if (s) return s;
    }
    return null;
  }

  function elementOptOut(cs, meta, systemDark) {
    return useDarkAppearance(cs, meta, systemDark) || hasLightOnly(cs, meta);
  }

  root.ADMDetect = { metaScheme, authoredTheme, estimateFromStyle, estimateAfterLayout, elementOptOut, Region };
  if (typeof module !== "undefined") module.exports = root.ADMDetect;
})(typeof globalThis !== "undefined" ? globalThis : this);
