(function () {
  "use strict";
  if (window.__admLoaded) return;
  window.__admLoaded = true;

  const C = globalThis.ADMColor;
  const P = globalThis.ADMPolicy;
  const D = globalThis.ADMDetect;
  const ATTR = "data-adm";
  const ATTR_BEFORE = "data-adm-b";
  const ATTR_AFTER = "data-adm-a";
  const ATTR_IMG = "data-adm-i";
  const ALL_ATTRS = [ATTR, ATTR_BEFORE, ATTR_AFTER, ATTR_IMG];
  const BUMP = ":is(#adm-x,*)";
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "META", "HEAD", "TITLE", "NOSCRIPT", "TEMPLATE", "BASE", "BR", "WBR"]);
  const isTop = window === window.top;

  let settings = null;
  let active = false;
  let verdict = "unknown";
  let locked = false;
  let styleEl = null;
  let observer = null;
  let blocks = new Map();
  let blockCss = new Map();
  let pendingRules = [];
  let state = null;
  let containers = new Map();
  let gridTimer = 0;
  const shadows = new Map();
  const pendingDefs = new Set();
  const info = new WeakMap();
  const dirty = new Set();
  let flushTimer = 0;

  const host = location.hostname;
  const darkQuery = matchMedia("(prefers-color-scheme: dark)");

  function wanted() {
    if (!settings || !settings.enabled) return false;
    if (settings.disabledHosts.includes(host)) return false;
    if (/^(moz-extension|chrome|resource|view-source):/.test(location.protocol)) return false;
    return settings.mode === "always" || darkQuery.matches;
  }

  // Identical declaration blocks share one rule, keeping the sheet small.
  function blockId(kind, decls) {
    let body = "";
    for (const k of Object.keys(decls).sort()) body += `${k}:${decls[k]} !important;`;
    const key = `${kind}|${body}`;
    let id = blocks.get(key);
    if (id === undefined) {
      id = blocks.size + 1;
      blocks.set(key, id);
      blockCss.set(String(id), body);
      const sel = kind === "b" ? `[${ATTR_BEFORE}="${id}"]${BUMP}::before` : kind === "a" ? `[${ATTR_AFTER}="${id}"]${BUMP}::after` : `[${ATTR}="${id}"]${BUMP}`;
      pendingRules.push(`${sel}{${body}}`);
    }
    return id;
  }

  function ensureStyle() {
    if (styleEl && styleEl.isConnected) return;
    styleEl = document.createElement("style");
    styleEl.setAttribute("media", "screen");
    styleEl.textContent = P.baseCss(settings, C);
    for (const [key, id] of blocks) pendingRules.push(ruleFor(key, id));
    (document.documentElement || document).appendChild(styleEl);
  }

  function ruleFor(key, id) {
    const [kind, body] = key.split("|", 2);
    const sel = kind === "b" ? `[${ATTR_BEFORE}="${id}"]${BUMP}::before` : kind === "a" ? `[${ATTR_AFTER}="${id}"]${BUMP}::after` : `[${ATTR}="${id}"]${BUMP}`;
    return `${sel}{${body}}`;
  }

  function flushRules() {
    if (!pendingRules.length) return;
    ensureStyle();
    const text = pendingRules.join("\n") + "\n";
    styleEl.appendChild(document.createTextNode(text));
    for (const el of shadows.values()) el.appendChild(document.createTextNode(text));
    pendingRules = [];
  }

  function adoptShadow(sr) {
    if (shadows.has(sr)) return;
    const el = document.createElement("style");
    el.textContent = styleEl ? styleEl.textContent : P.baseCss(settings, C);
    sr.appendChild(el);
    shadows.set(sr, el);
    if (observer) observer.observe(sr, OBSERVE_OPTS);
  }

  function shadowOf(el) {
    return el.openOrClosedShadowRoot || el.shadowRoot || null;
  }

  // Decisions must see authored colours, so the extension's sheets are off while reading.
  function withAuthoredStyles(fn) {
    const sheets = [styleEl, ...shadows.values()].map((e) => e && e.sheet).filter(Boolean);
    for (const sh of sheets) sh.disabled = true;
    try {
      return fn();
    } finally {
      for (const sh of sheets) sh.disabled = false;
    }
  }

  function stripSubtree(rootEl) {
    if (rootEl.removeAttribute) for (const a of ALL_ATTRS) rootEl.removeAttribute(a);
    for (const el of rootEl.querySelectorAll(`[${ATTR}],[${ATTR_BEFORE}],[${ATTR_AFTER}],[${ATTR_IMG}]`)) for (const a of ALL_ATTRS) el.removeAttribute(a);
  }

  function parentContext(el) {
    const parent = el.parentElement || (el.parentNode && el.parentNode.host) || null;
    return (parent && info.get(parent)) || P.rootContext(settings, C);
  }

  function computeSubtree(rootEl, writes, images) {
    const stack = [[rootEl, parentContext(rootEl)]];
    while (stack.length) {
      const [el, ctx] = stack.pop();
      if (SKIP_TAGS.has(el.tagName)) continue;
      for (const a of ALL_ATTRS) if (el.hasAttribute(a)) el.removeAttribute(a);
      const cs = getComputedStyle(el);
      const result = P.adjustElement(el, cs, ctx, state, C);
      info.set(el, result.ctx);
      const w = { el, attrs: { [ATTR]: ["e", result.decls] } };
      for (const [pseudo, attr, kind] of [["::before", ATTR_BEFORE, "b"], ["::after", ATTR_AFTER, "a"]]) {
        const pcs = getComputedStyle(el, pseudo);
        if (!pcs || pcs.content === "none" || pcs.content === "normal") continue;
        const decls = P.adjustPseudo(el, pcs, result.ctx, state, C);
        if (Object.keys(decls).length) w.attrs[attr] = [kind, decls];
      }
      writes.push(w);
      if (result.image) images.push({ el, image: result.image, cs });
      const kids = el.children;
      for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], result.ctx]);
      const sr = shadowOf(el);
      if (sr) {
        newShadows.push(sr);
        for (let i = sr.children.length - 1; i >= 0; i--) if (!shadows.has(sr) || sr.children[i] !== shadows.get(sr)) stack.push([sr.children[i], result.ctx]);
      } else if (el.localName.includes("-") && !customElements.get(el.localName) && !pendingDefs.has(el.localName)) {
        const name = el.localName;
        pendingDefs.add(name);
        customElements.whenDefined(name).then(() => setTimeout(() => {
          pendingDefs.delete(name);
          if (!active) return;
          for (const node of document.querySelectorAll(name)) dirty.add(node);
          for (const sr of shadows.keys()) for (const node of sr.querySelectorAll(name)) dirty.add(node);
          scheduleFlush(50);
        }, 50));
      }
    }
  }

  let newShadows = [];

  function processRoots(roots) {
    const writes = [];
    const images = [];
    newShadows = [];
    withAuthoredStyles(() => {
      for (const r of roots) computeSubtree(r, writes, images);
      if (state.swatches) {
        const removed = P.finishSwatches(state);
        const index = new Map(writes.map((w, i) => [w.el, i]));
        for (const el of removed) {
          const again = [];
          computeSubtree(el, again, []);
          if (index.has(el)) writes[index.get(el)] = again[0];
        }
      }
      P.finishText(state, C);
    });
    ensureStyle();
    for (const sr of newShadows) adoptShadow(sr);
    for (const { el, attrs } of writes) {
      for (const [attr, [kind, decls]] of Object.entries(attrs)) if (Object.keys(decls).length) el.setAttribute(attr, blockId(kind, decls));
    }
    flushRules();
    for (const job of images) handleImage(job);
  }

  async function handleImage({ el, image, cs }) {
    const I = globalThis.ADMImages;
    const svg = /\.svgz?([?#]|$)|^data:image\/svg/i.test(image.url);
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) return;
    if (image.kind === "content") {
      if (!el.complete) return;
      if (!image.forced && !svg && (!image.filtered || box.width > 260 || box.height > 260)) return;
      if (image.forced && !svg) return el.setAttribute(ATTR_IMG, "2");
      const res = await I.classify(image.url, { element: el, svg, fallback: box });
      if (!active || !el.isConnected) return;
      const veto = settings.adjustTextLegibility !== false && !image.forced && P.imageVetoed(el, state, C);
      let mode = P.imageMode({ ...image, veto }, res, box);
      if (veto && !svg) mode = 0;
      if (mode === 3) {
        const nat = res.width || box.width;
        const repl = await I.transformed(image.url, 3, settings, true, Math.round((box.width / nat) * 4) / 4);
        if (repl && active && el.isConnected) return addDecls(el, { content: repl });
      }
      if (mode) el.setAttribute(ATTR_IMG, String(mode));
      return;
    }
    let mode = 0;
    if (svg) {
      const res = await I.classify(image.url, { svg, fallback: box });
      mode = P.imageMode({ ...image, kind: "background", filtered: true }, res, box);
    } else if (image.forced) {
      mode = 2;
    } else {
      const first = await I.classify(image.url, {});
      if (!first || first.error || !active || !el.isConnected) return;
      const rect = P.spriteRect(el, cs, image.layer, first);
      if (!rect) return;
      const sub = await I.classify(image.url, { rect });
      mode = sub && !sub.error ? sub.kind : 0;
    }
    if (!mode || !active || !el.isConnected) return;
    const replacement = await I.transformed(image.url, mode, settings, svg);
    if (!replacement || !active || !el.isConnected) return;
    const layered = P.replaceBackgroundUrl(cs.backgroundImage, image.url, replacement);
    if (!layered) return;
    addDecls(el, { "background-image": layered });
  }

  function addDecls(el, extra) {
    const base = blockCss.get(el.getAttribute(ATTR) || "") || "";
    const decls = {};
    for (const d of base.split(";")) {
      const m = /^([^:]+):(.*) !important$/.exec(d.trim());
      if (m) decls[m[1]] = m[2];
    }
    Object.assign(decls, extra);
    el.setAttribute(ATTR, blockId("e", decls));
    flushRules();
  }

  function scheduleFlush(delay) {
    if (flushTimer) return;
    const run = () => {
      flushTimer = 0;
      if (!active) return dirty.clear();
      if (document.readyState === "loading" && headSheetsPending()) return;
      const roots = [...dirty].filter((n) => n.isConnected);
      dirty.clear();
      const top = roots.filter((n) => !roots.some((o) => o !== n && o.contains(n)));
      if (observer) observer.disconnect();
      if (top.includes(document.documentElement)) (state = P.makeState(settings, C, document, darkQuery.matches)), (state.containers = containers), scheduleGrids();
      processRoots(top);
      observe();
    };
    flushTimer = delay ? setTimeout(run, delay) : (queueMicrotask(run), -1);
  }

  function headSheetsPending() {
    if (!document.head) return false;
    for (const l of document.head.querySelectorAll('link[rel~="stylesheet" i]')) {
      if (!l.sheet && !l.disabled && (!l.media || matchMedia(l.media).matches)) return true;
    }
    return false;
  }

  function onMutations(records) {
    let full = false;
    for (const r of records) {
      if (r.type === "childList") {
        for (const n of r.addedNodes) {
          if (n.nodeType !== 1 || n === styleEl || (n.tagName === "STYLE" && [...shadows.values()].includes(n))) continue;
          if (n.tagName === "STYLE" || (n.tagName === "LINK" && /stylesheet/i.test(n.rel))) {
            n.addEventListener("load", () => queueFullPass(), { once: true });
            n.addEventListener("error", () => queueFullPass(), { once: true });
            full = true;
          } else dirty.add(n);
        }
      } else if (r.type === "attributes" && r.target.nodeType === 1) {
        dirty.add(r.target);
      }
    }
    if (full) return queueFullPass();
    if (dirty.size) scheduleFlush(document.readyState === "loading" ? 0 : 100);
  }

  function queueFullPass() {
    if (!document.documentElement) return;
    dirty.add(document.documentElement);
    scheduleFlush(document.readyState === "complete" ? 100 : 0);
  }

  const OBSERVE_OPTS = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "open", "src", "srcset", "type", "disabled", "checked", "selected", "aria-expanded"],
  };

  function observe() {
    if (!observer) observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, OBSERVE_OPTS);
    for (const sr of shadows.keys()) observer.observe(sr, OBSERVE_OPTS);
  }

  function activate() {
    if (active || !document.documentElement) return;
    active = true;
    (state = P.makeState(settings, C, document, darkQuery.matches)), (state.containers = containers), scheduleGrids();
    ensureStyle();
    document.documentElement.setAttribute("data-adm-busy", "");
    processRoots([document.documentElement]);
    observe();
    requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement && document.documentElement.removeAttribute("data-adm-busy")));
    document.addEventListener("load", onResourceLoad, true);
    scheduleScans();
    document.addEventListener("DOMContentLoaded", () => queueFullPass(), { once: true });
  }

  function deactivate() {
    if (!active) return;
    active = false;
    if (observer) observer.disconnect();
    document.removeEventListener("load", onResourceLoad, true);
    if (styleEl) styleEl.remove();
    styleEl = null;
    for (const [sr, el] of shadows) {
      el.remove();
      stripSubtree(sr);
    }
    shadows.clear();
    blocks = new Map();
    blockCss = new Map();
    pendingRules = [];
    containers = new Map();
    clearTimeout(gridTimer);
    if (document.documentElement) stripSubtree(document.documentElement);
  }

  // Shadow roots attached after a pass are invisible to MutationObserver; rescan for them.
  function scanShadows() {
    if (!active || !document.documentElement) return;
    const roots = [document, ...shadows.keys()];
    let found = false;
    for (const r of roots) {
      const walker = document.createTreeWalker(r, NodeFilter.SHOW_ELEMENT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const sr = shadowOf(n);
        if (sr && !shadows.has(sr)) (dirty.add(n), (found = true));
      }
    }
    if (found) scheduleFlush(0);
  }

  function scheduleScans() {
    let delay = 250;
    const tick = () => {
      scanShadows();
      if ((delay *= 2) <= 16000 && active) setTimeout(tick, delay);
    };
    setTimeout(tick, delay);
    window.addEventListener("load", () => setTimeout(scanShadows, 100), { once: true });
  }

  function onResourceLoad(e) {
    const t = e.target;
    if (active && t && t.tagName === "IMG") {
      dirty.add(t);
      scheduleFlush(100);
      scheduleGrids();
    }
  }

  function scheduleGrids() {
    clearTimeout(gridTimer);
    gridTimer = setTimeout(updateGrids, 200);
  }

  // Grid containers depend on image sizes, so they are recomputed after passes and image loads.
  function updateGrids() {
    if (!active || !document.body || settings.preserveImageGrids === false) return;
    const next = P.computeImageGrids([document, ...shadows.keys()], info, C);
    const key = (c) => (c ? C.format(c) : "-");
    const changed = [];
    for (const [el, c] of next) if (!containers.has(el) || key(containers.get(el)) !== key(c)) changed.push(el);
    for (const el of containers.keys()) if (!next.has(el)) changed.push(el);
    containers = next;
    if (state) state.containers = next;
    for (const el of changed) if (el.isConnected) dirty.add(el);
    if (changed.length) scheduleFlush(0);
  }

  function apply() {
    const on = wanted() && (verdict === "unknown" || verdict === "light");
    if (on) activate();
    else deactivate();
    if (isTop) browser.runtime.sendMessage({ type: "verdict", verdict: wanted() ? verdict : "off" }).catch(() => {});
  }

  // Safari: stage 0 scores styles before first reveal, stage 1 measures layout once and locks.
  function detect(stage) {
    if (!isTop || locked || !wanted() || !document.documentElement || !document.body) return;
    const T = settings.luminanceThreshold || 0.375;
    const result = withAuthoredStyles(() => {
      const authored = D.authoredTheme(document, window, darkQuery.matches);
      if (authored) return authored;
      return stage === 0 ? D.estimateFromStyle(document, window, T, C) : D.estimateAfterLayout(document, window, T, C);
    });
    if (stage === 1) locked = true;
    if (result) verdict = result;
    apply();
  }

  function startDetection() {
    if (!isTop) return;
    const run = () => {
      detect(0);
      requestAnimationFrame(() => requestAnimationFrame(() => detect(1)));
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, { once: true });
    else run();
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "settings") {
      useSettings(msg.settings);
    } else if (msg.type === "verdict" && !isTop) {
      verdict = msg.verdict === "off" ? "dark" : msg.verdict;
      if (settings) apply();
    }
  });
  darkQuery.addEventListener("change", () => {
    if (active) deactivate();
    apply();
  });
  window.addEventListener("beforeprint", deactivate);
  window.addEventListener("afterprint", apply);

  const DEFAULTS = {
    enabled: true, mode: "system", disabledHosts: [], quirks: {}, strength: 0.88, whitePoint: 0.12, adjustImages: true,
    adjustTextLegibility: true, luminanceThreshold: 0.375, surfaceDepthMode: 3, neutralizeBlendModes: true, gradientCheck: true,
  };
  let started = false;

  function start() {
    started = true;
    const begin = () => {
      apply();
      startDetection();
    };
    if (document.documentElement) begin();
    else new MutationObserver((_, o) => document.documentElement && (o.disconnect(), begin())).observe(document, { childList: true });
  }

  function useSettings(next) {
    const merged = { ...DEFAULTS, ...next };
    if (settings && JSON.stringify(settings) === JSON.stringify(merged)) return;
    const repaint = active && settings && ["strength", "whitePoint", "adjustImages", "adjustTextLegibility"].some((k) => settings[k] !== merged[k]);
    settings = merged;
    if (!started) return start();
    if (repaint) deactivate();
    apply();
  }

  // Settings arrive synchronously from a registered snippet (or defaults), so the first paint is already adapted.
  if (window.__admSettings) useSettings(window.__admSettings);
  else {
    try {
      Object.defineProperty(window, "__admSettings", { configurable: true, get: () => settings, set: (v) => useSettings(v) });
    } catch (e) {
      void e;
    }
    useSettings(DEFAULTS);
  }
  browser.runtime.sendMessage({ type: "settings" }).then((s) => s && useSettings(s)).catch(() => {});
  if (!isTop) {
    browser.runtime.sendMessage({ type: "getVerdict" }).then((v) => {
      if (v && v !== "unknown") (verdict = v === "off" ? "dark" : v), apply();
    }).catch(() => {});
  }
})();
