(function () {
  "use strict";
  if (window.__admLoaded) return;
  window.__admLoaded = true;

  const C = globalThis.ADMColor;
  const P = globalThis.ADMPolicy;
  const D = globalThis.ADMDetect;
  const Q = globalThis.ADMPseudo;
  const PREFIX = "data-adm-";
  const ATTR_IMG = "data-adm-i";
  const BUMP = ":is(#adm-x,*)";
  const FREEZE = `*${BUMP},*${BUMP}::before,*${BUMP}::after{transition-duration:0s !important;transition-delay:0s !important}`;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "META", "HEAD", "TITLE", "NOSCRIPT", "TEMPLATE", "BASE", "BR", "WBR"]);
  const isTop = window === window.top;
  const now = () => performance.now();
  const DUTY = 9;
  const LOAD_DUTY = 1;
  const MAX_GAP = 4000;
  const HIDDEN_GAP = 2000;
  const SOFT_QUIET = 400;

  let settings = null;
  let active = false;
  let verdict = "unknown";
  let locked = false;
  let observer = null;
  let state = null;
  let containers = new Map();
  let gridTimer = 0;
  const sheets = new Map();
  const queued = new Set();
  const ownStyles = new WeakSet();
  let blocks = new Map();
  let blockText = [""];
  let blockKey = [""];
  let blockAttr = [""];
  let compactAt = 3000;
  let applied = new WeakMap();
  const pendingDefs = new Set();
  const info = new WeakMap();
  const dirty = new Set();
  let flushTimer = 0;
  let flushFrame = 0;
  let flushAt = 0;
  let microFlush = false;
  let nextAllowed = 0;
  let lastPass = 0;
  let restyle = 0;
  let jobs = 0;
  let pseudoIx = null;
  let pseudoSets = null;
  let pseudoOff = false;
  let seen = 0;
  let audits = 0;
  let domReady = document.readyState === "complete";
  let tail = true;
  let late = 0;

  const host = location.hostname;
  const darkQuery = matchMedia("(prefers-color-scheme: dark)");

  function wanted() {
    if (!settings || !settings.enabled) return false;
    if (settings.disabledHosts.includes(host)) return false;
    if (/^(moz-extension|chrome|resource|view-source):/.test(location.protocol)) return false;
    return settings.mode === "always" || darkQuery.matches;
  }

  const hasKeys = (o) => {
    for (const k in o) return true;
    return false;
  };

  // The block id is part of the attribute name: rules are bucketed by attribute name, so an element only tests its own.
  function blockId(kind, decls, tag) {
    let body = "";
    for (const k of Object.keys(decls).sort()) body += `${k}:${decls[k]} !important;`;
    const key = `${kind}${tag || ""}|${body}`;
    let id = blocks.get(key);
    if (id === undefined) {
      id = blockText.length;
      blocks.set(key, id);
      blockKey.push(key);
      blockAttr.push(PREFIX + id);
      const pseudo = kind === "b" ? "::before" : kind === "a" ? "::after" : "";
      blockText.push(`${tag ? CSS.escape(tag) : ""}[${PREFIX}${id}]${BUMP}${pseudo}{${body}}`);
    }
    return id;
  }

  // One <style> per tree scope: rule 0 holds the overrides, rule 1 freezes transitions; both switch through their media lists.
  function sheetFor(scope) {
    let s = sheets.get(scope);
    if (s && s.el.isConnected && s.el.sheet) return s;
    if (s) s.el.remove();
    const el = document.createElement("style");
    el.textContent = `@media screen{${P.baseCss(settings, C)}}\n@media not all{${FREEZE}}`;
    ownStyles.add(el);
    (scope === document ? document.documentElement : scope).appendChild(el);
    const sheet = el.sheet;
    if (!sheet || sheet.cssRules.length < 2) return el.remove(), null;
    const ids = s ? s.ids : new Set();
    s = { el, ids, order: [], ovr: sheet.cssRules[0], frz: sheet.cssRules[1], base: 0, queue: [...ids], raw: false, frozen: false };
    s.base = s.ovr.cssRules.length;
    sheets.set(scope, s);
    if (s.queue.length) queued.add(s);
    if (scope !== document && observer) observer.observe(scope, OBSERVE_OPTS);
    return s;
  }

  function flushRules() {
    for (const s of queued) {
      const ids = s.queue;
      s.queue = [];
      if (!s.el.isConnected || !s.el.sheet) continue;
      for (const id of ids) {
        try {
          s.ovr.insertRule(blockText[id], s.base + s.order.length);
          s.order.push(id);
        } catch (e) {
          void e;
        }
      }
    }
    queued.clear();
  }

  const HOSTS = new Set("article aside blockquote body div footer h1 h2 h3 h4 h5 h6 header main nav p section span".split(" ").flatMap((t) => [t, t.toUpperCase()]));
  function shadowOf(el) {
    const tag = el.tagName;
    if (!HOSTS.has(tag) && !tag.includes("-")) return null;
    const sr = el.openOrClosedShadowRoot;
    return sr === undefined ? el.shadowRoot : sr;
  }

  // Authored colours are read with the overrides off; the switch is undone in a microtask, so every read of a task shares one restyle.
  let raw = null;
  const frozen = new Set();
  let settleFrame = 0;
  let settleTimer = 0;

  function rawScope(scope) {
    const s = sheetFor(scope);
    if (!s) return null;
    if (!raw) (raw = new Set()), queueMicrotask(endRaw);
    if (!s.raw) {
      if (!s.frozen) (s.frz.media.mediaText = "all"), (s.frozen = true), frozen.add(s);
      s.ovr.media.mediaText = "not all";
      s.raw = true;
      raw.add(s);
    }
    return s;
  }

  function rawAround(el) {
    for (let n = el; n; ) {
      const p = n.parentNode;
      if (!p) break;
      if (p.nodeType === 9) {
        rawScope(p);
        break;
      }
      if (p.nodeType === 11) {
        rawScope(p);
        n = p.host;
        continue;
      }
      const sr = shadowOf(p);
      if (sr) rawScope(sr);
      n = p;
    }
  }

  function rawAll() {
    if (!active) return;
    rawScope(document);
    for (const scope of [...sheets.keys()]) if (scope !== document) rawScope(scope);
  }

  function endRaw() {
    if (microFlush) return queueMicrotask(endRaw);
    const set = raw;
    raw = null;
    if (!set) return;
    for (const s of set) {
      s.raw = false;
      if (s.el.isConnected && s.el.sheet) s.ovr.media.mediaText = "screen";
    }
    cancelAnimationFrame(settleFrame);
    clearTimeout(settleTimer);
    let frames = 0;
    const tick = () => (++frames < 2 ? (settleFrame = requestAnimationFrame(tick)) : thaw(false));
    settleFrame = requestAnimationFrame(tick);
    settleTimer = setTimeout(thaw, 500, true);
  }

  // The overrides must be styled once more while still frozen; only then may transitions run again.
  function thaw(force) {
    cancelAnimationFrame(settleFrame);
    clearTimeout(settleTimer);
    if (raw) return;
    if (force && document.documentElement) void getComputedStyle(document.documentElement).opacity;
    for (const s of frozen) {
      s.frozen = false;
      if (s.el.isConnected && s.el.sheet) s.frz.media.mediaText = "not all";
    }
    frozen.clear();
  }

  function parentContext(el) {
    const parent = el.parentElement || (el.parentNode && el.parentNode.host) || null;
    return (parent && info.get(parent)) || P.rootContext(settings, C);
  }

  function computeSubtree(rootEl, writes) {
    const els = [rootEl];
    const ctxs = [parentContext(rootEl)];
    const scopes = [rootEl.getRootNode()];
    const flats = [scopes[0] === document && !(rootEl.parentElement && shadowOf(rootEl.parentElement))];
    const kids = [];
    const texts = settings.adjustTextLegibility !== false;
    while (els.length) {
      const el = els.pop();
      const pctx = ctxs.pop();
      const scope = scopes.pop();
      const flat = flats.pop();
      if (SKIP_TAGS.has(el.tagName)) continue;
      const cs = getComputedStyle(el);
      if (!cs) continue;
      let text = null;
      kids.length = 0;
      for (let k = el.firstChild; k; k = k.nextSibling) {
        const type = k.nodeType;
        if (type === 1) kids.push(k);
        else if (type === 3 && texts && !text && /\S/.test(k.data)) text = k;
      }
      const result = P.adjustElement(el, cs, pctx, state, C, text);
      const ctx = result.ctx;
      const image = result.image;
      info.set(el, ctx);
      const w = { el, scope, e: result.decls, b: null, a: null, image, cs: image ? cs : null, bg: image && image.kind === "background" ? cs.backgroundImage : null };
      const sr = shadowOf(el);
      const sides = !pseudoIx || !flat || sr ? 3 : Q.may(el, pseudoIx, pseudoSets);
      const audit = sides !== 3 && ++audits % 61 === 0;
      let missed = false;
      if (audit || sides & 1) {
        const pcs = getComputedStyle(el, "::before");
        const content = pcs ? pcs.content : "";
        if (content && content !== "none" && content !== "normal") {
          const decls = P.adjustPseudo(el, pcs, ctx, state, C);
          if (hasKeys(decls)) w.b = decls;
          missed = !(sides & 1);
        }
      }
      if (audit || sides & 2) {
        const pcs = getComputedStyle(el, "::after");
        const content = pcs ? pcs.content : "";
        if (content && content !== "none" && content !== "normal") {
          const decls = P.adjustPseudo(el, pcs, ctx, state, C);
          if (hasKeys(decls)) w.a = decls;
          missed = missed || !(sides & 2);
        }
      }
      if (missed) (pseudoIx = null), (pseudoOff = true), queueFullPass();
      writes.push(w);
      const inner = scope === document && !sr;
      for (let i = kids.length - 1; i >= 0; i--) els.push(kids[i]), ctxs.push(ctx), scopes.push(scope), flats.push(inner);
      if (sr) {
        const s = rawScope(sr);
        for (let k = sr.lastElementChild; k; k = k.previousElementSibling) if (!s || k !== s.el) els.push(k), ctxs.push(ctx), scopes.push(sr), flats.push(false);
      } else if (el.tagName.includes("-") && !pendingDefs.has(el.localName) && !customElements.get(el.localName)) {
        const name = el.localName;
        pendingDefs.add(name);
        customElements.whenDefined(name).then(() => setTimeout(() => {
          pendingDefs.delete(name);
          if (!active) return;
          for (const node of document.querySelectorAll(name)) dirty.add(node);
          for (const scope of sheets.keys()) if (scope !== document) for (const node of scope.querySelectorAll(name)) dirty.add(node);
          scheduleFlush(50);
        }, 50));
      }
    }
  }

  function stripStale(el) {
    for (const name of el.getAttributeNames()) if (name.startsWith("data-adm")) el.removeAttribute(name);
  }

  function setBlock(el, rec, slot, id, s) {
    if (id && s && !s.ids.has(id)) s.ids.add(id), s.queue.push(id), queued.add(s);
    const old = rec[slot];
    if (old === id) {
      if (id && !el.hasAttribute(blockAttr[id])) el.setAttribute(blockAttr[id], "");
      return 0;
    }
    if (old) el.removeAttribute(blockAttr[old]);
    if (id) el.setAttribute(blockAttr[id], "");
    rec[slot] = id;
    return 1;
  }

  function write(w) {
    const el = w.el;
    let rec = applied.get(el);
    if (!rec) {
      applied.set(el, (rec = { e: 0, b: 0, a: 0, i: 0, base: null, bg: null, job: 0 }));
      if (el.hasAttributes()) stripStale(el);
    }
    rec.base = w.image || el.tagName === "IMG" ? w.e : null;
    rec.bg = w.bg;
    const s = sheets.get(w.scope);
    let n = setBlock(el, rec, "e", hasKeys(w.e) ? blockId("e", w.e) : 0, s);
    n += setBlock(el, rec, "b", w.b ? blockId("b", w.b) : 0, s);
    n += setBlock(el, rec, "a", w.a ? blockId("a", w.a) : 0, s);
    if (!w.image && rec.i) el.removeAttribute(ATTR_IMG), (rec.i = 0), n++;
    return n;
  }

  function processRoots(roots, softRoots) {
    const t0 = now();
    for (const r of roots) rawAround(r);
    void getComputedStyle(document.documentElement).opacity;
    restyle = now() - t0;
    const writes = [];
    const ends = [];
    state.root = document.documentElement;
    state.body = document.body;
    state.epoch++;
    const size = roots[0] === document.documentElement ? document.getElementsByTagName("*").length : 0;
    pseudoIx = !pseudoOff && seen + size > 3000 ? Q.index(document) : null;
    pseudoSets = pseudoIx && Q.collect(pseudoIx, roots, document);
    for (const r of roots) computeSubtree(r, writes), ends.push(writes.length);
    seen += writes.length;
    if (state.swatches) {
      const removed = P.finishSwatches(state);
      const index = new Map();
      if (removed.length) writes.forEach((w, i) => index.set(w.el, i));
      for (const el of removed) {
        const again = [];
        computeSubtree(el, again);
        if (index.has(el)) writes[index.get(el)] = again[0];
      }
    }
    P.finishText(state, C);
    P.sweep(state);
    for (let r = 0, i = 0; r < roots.length; r++) {
      let changed = 0;
      for (; i < ends[r]; i++) changed += write(writes[i]);
      if (softRoots && softRoots.has(roots[r])) changed ? softClean.delete(roots[r]) : softClean.set(roots[r], (softClean.get(roots[r]) || 0) + 1);
    }
    flushRules();
    for (const w of writes) if (w.image) handleImage(w);
  }

  function setImageMode(el, rec, mode) {
    if (rec.i === mode) return;
    if (mode) el.setAttribute(ATTR_IMG, String(mode));
    else el.removeAttribute(ATTR_IMG);
    rec.i = mode;
  }

  function setExtra(el, rec, extra) {
    const scope = el.getRootNode();
    if (!rec.base || (scope !== document && !scope.host)) return;
    const decls = extra ? Object.assign({}, rec.base, extra) : rec.base;
    setBlock(el, rec, "e", hasKeys(decls) ? blockId("e", decls, extra ? el.localName : "") : 0, sheets.get(scope) || sheetFor(scope));
    flushRules();
  }

  function settleImage(el, rec, mode, extra) {
    setImageMode(el, rec, mode);
    setExtra(el, rec, extra);
  }

  async function handleImage({ el, image, cs }) {
    const I = globalThis.ADMImages;
    const rec = applied.get(el);
    if (!rec) return;
    const job = (rec.job = ++jobs);
    const stale = () => !active || !el.isConnected || rec.job !== job;
    const svg = /\.svgz?([?#]|$)|^data:image\/svg/i.test(image.url);
    const box = el.getBoundingClientRect();
    if (image.kind === "content") {
      if (!box.width || !box.height || !el.complete) return settleImage(el, rec, 0, null);
      if (!image.forced && !svg && (!image.filtered || box.width > 260 || box.height > 260)) return settleImage(el, rec, 0, null);
      if (image.forced && !svg) return settleImage(el, rec, 2, null);
      const res = await I.classify(image.url, { element: el, svg, fallback: box });
      if (stale()) return;
      const veto = settings.adjustTextLegibility !== false && !image.forced && P.imageVetoed(el, state, C);
      let mode = P.imageMode({ ...image, veto }, res, box);
      if (veto && !svg) mode = 0;
      if (mode === 3) {
        const nat = res.width || box.width;
        const repl = await I.transformed(image.url, 3, settings, true, Math.round((box.width / nat) * 4) / 4);
        if (stale()) return;
        if (repl) return settleImage(el, rec, 0, { content: repl });
      }
      return settleImage(el, rec, mode, null);
    }
    if (!box.width || !box.height) return;
    let mode = 0;
    if (svg) {
      const res = await I.classify(image.url, { svg, fallback: box });
      mode = P.imageMode({ ...image, kind: "background", filtered: true }, res, box);
    } else if (image.forced) {
      mode = 2;
    } else {
      const first = await I.classify(image.url, {});
      if (!first || first.error || stale()) return;
      const rect = P.spriteRect(el, cs, image.layer, first);
      if (!rect) return;
      const sub = await I.classify(image.url, { rect });
      mode = sub && !sub.error ? sub.kind : 0;
    }
    if (!mode || stale()) return;
    const replacement = await I.transformed(image.url, mode, settings, svg);
    if (!replacement || stale()) return;
    const layered = P.replaceBackgroundUrl((rec.base && rec.base["background-image"]) || rec.bg || "", image.url, replacement);
    if (layered) setExtra(el, rec, { "background-image": layered });
  }

  // Dirty nodes covered by a dirty ancestor are dropped; the walk is O(depth) per node.
  function topRoots() {
    const out = [];
    for (const n of dirty) {
      if (!n.isConnected) continue;
      let p = n;
      do p = p.parentNode || p.host;
      while (p && !dirty.has(p));
      if (!p) out.push(n);
    }
    return out;
  }

  function scheduleFlush(delay, urgent) {
    if (microFlush) return;
    const t = now();
    let at = t + delay;
    if (!urgent) at = Math.max(at, nextAllowed, document.hidden ? lastPass + HIDDEN_GAP : 0);
    if (flushTimer) {
      if (at >= flushAt) return;
      clearTimeout(flushTimer);
      cancelAnimationFrame(flushFrame);
      flushTimer = flushFrame = 0;
    }
    flushAt = at;
    if (at > t) flushTimer = setTimeout(run, at - t);
    else if (urgent || document.readyState !== "loading") (microFlush = true), queueMicrotask(run);
    else (flushFrame = requestAnimationFrame(run)), (flushTimer = setTimeout(run, 200));
  }

  function run() {
    clearTimeout(flushTimer);
    cancelAnimationFrame(flushFrame);
    microFlush = false;
    flushTimer = flushFrame = 0;
    if (!active) return dirty.clear();
    if (document.readyState === "loading" && headSheetsPending()) return;
    const t0 = now();
    let top = topRoots();
    dirty.clear();
    if (!top.length) return;
    const softRoots = softPending.size ? new Set(top.filter((n) => softPending.has(n))) : null;
    softPending.clear();
    if (document.readyState === "loading" && top.includes(document.body)) top = [document.documentElement];
    if (top[0] === document.documentElement) newState(), (tail = false), (late = 0);
    processRoots(top, softRoots);
    if (blockText.length > compactAt) compactBlocks();
    lastPass = now();
    // A pass forces one restyle and causes two more, so the next one waits in proportion to all three.
    const duty = document.readyState === "loading" ? LOAD_DUTY : DUTY;
    nextAllowed = lastPass + Math.min(MAX_GAP, duty * (lastPass - t0 + 2 * restyle));
  }

  function newState() {
    state = P.makeState(settings, C, document, darkQuery.matches);
    state.containers = containers;
    scheduleGrids();
  }

  function headSheetsPending() {
    if (!document.head) return false;
    for (const l of document.head.querySelectorAll('link[rel~="stylesheet" i]')) {
      if (!l.sheet && !l.disabled && (!l.media || matchMedia(l.media).matches)) return true;
    }
    return false;
  }

  function ruleSelectors(text, out, limit) {
    for (const part of P.splitTop(text)) {
      const pseudo = /::([\w-]+)/.exec(part);
      if (!pseudo) out.push(part);
      else if (/^(before|after)$/i.test(pseudo[1])) out.push(part.replace(/::(before|after)/gi, "") || "*");
      else if (/^(part|slotted)$/i.test(pseudo[1])) return false;
      if (/^(\*|html|body|:root)$/i.test(out[out.length - 1] || "")) return false;
    }
    return out.length <= limit;
  }

  const IGNORED_RULES = new Set(["CSSFontFaceRule", "CSSCounterStyleRule", "CSSPageRule", "CSSNamespaceRule", "CSSKeyframesRule", "CSSFontFeatureValuesRule", "CSSFontPaletteValuesRule", "CSSStartingStyleRule", "CSSPositionTryRule"]);
  const GROUP_RULES = new Set(["CSSMediaRule", "CSSSupportsRule", "CSSLayerBlockRule", "CSSContainerRule"]);

  function collectSelectors(group, out, seen) {
    const rules = group.cssRules;
    for (let i = 0; i < rules.length; i++) {
      if (++seen.n > 4 * seen.limit) return false;
      const rule = rules[i];
      const kind = Object.prototype.toString.call(rule).slice(8, -1);
      if (kind === "CSSStyleRule") {
        if ((rule.cssRules && rule.cssRules.length) || !ruleSelectors(rule.selectorText, out, seen.limit)) return false;
      } else if (GROUP_RULES.has(kind)) {
        if (!collectSelectors(rule, out, seen)) return false;
      } else if (!IGNORED_RULES.has(kind)) {
        if (kind === "CSSImportRule") seen.imports = true;
        return false;
      }
    }
    return true;
  }

  // A new stylesheet can only restyle what its selectors match, or its own shadow tree; true means redo the whole document.
  const settled = new WeakSet();
  function sheetChanged(node) {
    const scope = node.getRootNode();
    if (scope !== document) {
      if (scope.host) dirty.add(scope.host);
      return false;
    }
    try {
      const sheet = node.sheet;
      if (!sheet) return false;
      const selectors = [];
      const seen = { n: 0, imports: false, limit: Math.max(20, Math.min(1500, Math.floor(4e6 / document.getElementsByTagName("*").length))) };
      const narrow = collectSelectors(sheet, selectors, seen);
      if (!seen.imports) settled.add(node);
      if (!narrow) return true;
      if (selectors.length) for (const el of document.querySelectorAll(selectors.join(","))) dirty.add(el);
      return false;
    } catch (e) {
      return true;
    }
  }

  function sheetLoaded(node) {
    if (!active) return;
    if (!settled.has(node) && sheetChanged(node)) return queueFullPass();
    if (dirty.size) scheduleFlush(document.readyState === "loading" ? 0 : 100);
  }

  // Inline style changes that cannot alter a colour decision (moves, fades, numeric variables) wait until the animation is quiet.
  const SOFT_PROPS = new Set([
    "translate", "rotate", "scale", "transform-origin", "top", "right", "bottom", "left", "inset-block-start", "inset-block-end",
    "inset-inline-start", "inset-inline-end", "transition-property", "transition-duration", "transition-timing-function",
    "transition-delay", "transition-behavior", "cursor", "pointer-events", "user-select", "touch-action", "stroke-dashoffset", "stroke-dasharray",
  ]);
  const NUMERIC = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?[a-z%]*$/i;
  const signatures = new WeakMap();
  const softClean = new WeakMap();
  const softDirty = new Set();
  const softPending = new Set();
  let softTimer = 0;
  let softLast = 0;
  let probe = null;

  function styleSignature(text) {
    const sig = { text, hard: "", soft: "" };
    if (!text) return sig;
    if (!probe) probe = document.createElement("i");
    const style = probe.style;
    style.cssText = text;
    for (let i = 0; i < style.length; i++) {
      const prop = style.item(i);
      const value = style.getPropertyValue(prop);
      if (!value) return (sig.hard = text), sig;
      const entry = `${prop}:${value}${style.getPropertyPriority(prop) ? "!" : ""};`;
      if (prop === "transform") (sig.hard += value === "none" ? "t0;" : "t1;"), (sig.soft += entry);
      else if (prop === "opacity" && /^(\d+\.?\d*|\.\d+)$/.test(value)) (sig.hard += +value <= 0 ? "o0;" : +value < 0.2 ? "o1;" : +value < 1 ? "o2;" : "o3;"), (sig.soft += entry);
      else if (SOFT_PROPS.has(prop) || (prop.startsWith("--") && NUMERIC.test(value))) sig.soft += entry;
      else sig.hard += entry;
    }
    return sig;
  }

  function styleChange(el, before, after) {
    let old = signatures.get(el);
    if (!old || old.text !== before) old = styleSignature(before);
    const next = styleSignature(after);
    signatures.set(el, next);
    return old.hard !== next.hard ? 2 : old.soft !== next.soft ? 1 : 0;
  }

  function flushSoft() {
    softTimer = 0;
    const wait = softLast + SOFT_QUIET - now();
    if (wait > 1) return void (softTimer = setTimeout(flushSoft, wait));
    for (const el of softDirty) if (el.isConnected) dirty.add(el), softPending.add(el);
    softDirty.clear();
    if (dirty.size) scheduleFlush(0);
  }

  function attributeChanged(el, before) {
    for (const name in before) {
      const after = el.getAttribute(name);
      if (before[name] === after) continue;
      const change = name === "style" ? styleChange(el, before[name], after) : 2;
      if (change === 2) return dirty.add(el);
      if (change === 1 && (softClean.get(el) || 0) < 2) {
        softDirty.add(el);
        softLast = now();
        if (!softTimer) softTimer = setTimeout(flushSoft, SOFT_QUIET);
      }
    }
  }

  function onMutations(records) {
    let full = false;
    let changes = null;
    for (const r of records) {
      if (r.type === "childList") {
        const added = r.addedNodes;
        for (let i = 0, len = added.length; i < len; i++) {
          const n = added[i];
          if (n.nodeType !== 1) continue;
          const tag = n.tagName;
          if (tag === "STYLE" && ownStyles.has(n)) {
            const s = sheets.get(n.getRootNode());
            if (!s || s.el !== n) n.remove();
          } else if (tag === "STYLE" || (tag === "LINK" && /stylesheet/i.test(n.rel))) {
            n.addEventListener("load", () => sheetLoaded(n), { once: true });
            n.addEventListener("error", () => sheetLoaded(n), { once: true });
            if (sheetChanged(n)) full = true;
          } else if (!SKIP_TAGS.has(tag)) {
            dirty.add(n);
            if (domReady) continue;
            if (document.readyState === "loading") tail = true;
            else if (document.readyState === "complete") domReady = true;
            else late += 1 + n.getElementsByTagName("*").length;
          }
        }
      } else if (r.type === "attributes" && r.target.nodeType === 1) {
        if (!changes) changes = new Map();
        let before = changes.get(r.target);
        if (!before) changes.set(r.target, (before = {}));
        if (!(r.attributeName in before)) before[r.attributeName] = r.oldValue;
      }
    }
    if (changes) for (const [el, before] of changes) attributeChanged(el, before);
    if (full) return queueFullPass();
    if (dirty.size) scheduleFlush(document.readyState === "loading" ? 0 : 100);
  }

  function queueFullPass(urgent) {
    if (!document.documentElement) return;
    dirty.add(document.documentElement);
    scheduleFlush(document.readyState === "complete" ? 100 : 0, urgent);
  }

  const OBSERVE_OPTS = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ["class", "style", "hidden", "open", "src", "srcset", "type", "disabled", "checked", "selected", "aria-expanded"],
  };

  function observe() {
    if (!observer) observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, OBSERVE_OPTS);
    for (const scope of sheets.keys()) if (scope !== document) observer.observe(scope, OBSERVE_OPTS);
  }

  function onReady() {
    domReady = true;
    if (tail || late > Math.max(50, document.getElementsByTagName("*").length / 50)) queueFullPass(true);
    else if (dirty.size) scheduleFlush(0, true);
  }
  const onVisible = () => !document.hidden && active && dirty.size && scheduleFlush(0, true);

  function activate() {
    if (active || !document.documentElement) return;
    active = true;
    newState();
    tail = false;
    late = 0;
    processRoots([document.documentElement]);
    observe();
    document.addEventListener("load", onResourceLoad, true);
    document.addEventListener("visibilitychange", onVisible);
    scheduleScans();
    document.addEventListener("DOMContentLoaded", onReady, { once: true });
  }

  const scopes = () => new Set([document, ...sheets.keys()]);

  function eachElement(fn) {
    for (const scope of scopes()) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) fn(n);
    }
  }

  function deactivate() {
    if (!active) return;
    active = false;
    if (observer) observer.disconnect();
    document.removeEventListener("load", onResourceLoad, true);
    document.removeEventListener("visibilitychange", onVisible);
    document.removeEventListener("DOMContentLoaded", onReady);
    for (const t of [flushTimer, softTimer, gridTimer, settleTimer]) clearTimeout(t);
    cancelAnimationFrame(settleFrame);
    cancelAnimationFrame(flushFrame);
    flushTimer = softTimer = 0;
    for (const s of sheets.values()) s.el.remove();
    eachElement((el) => el.hasAttributes() && stripStale(el));
    sheets.clear();
    queued.clear();
    frozen.clear();
    raw = null;
    blocks = new Map();
    blockText = [""];
    blockKey = [""];
    blockAttr = [""];
    compactAt = 3000;
    applied = new WeakMap();
    containers = new Map();
    dirty.clear();
    softDirty.clear();
    softPending.clear();
    nextAllowed = 0;
  }

  function compactBlocks() {
    const live = new Set();
    eachElement((el) => {
      const rec = applied.get(el);
      if (rec) live.add(rec.e), live.add(rec.b), live.add(rec.a);
    });
    for (const s of sheets.values()) {
      if (!s.el.isConnected || !s.el.sheet) continue;
      for (let i = s.order.length - 1; i >= 0; i--) {
        if (live.has(s.order[i])) continue;
        s.ovr.deleteRule(s.base + i);
        s.ids.delete(s.order[i]);
        s.order.splice(i, 1);
      }
    }
    for (let id = 1; id < blockText.length; id++) {
      if (live.has(id) || blockKey[id] === null) continue;
      blocks.delete(blockKey[id]);
      blockKey[id] = blockText[id] = null;
    }
    compactAt = blockText.length + Math.max(3000, 2 * live.size);
  }

  // Shadow roots attached after a pass are invisible to MutationObserver; rescan for them.
  function scanShadows() {
    if (!active || !document.documentElement) return;
    let found = false;
    for (const r of scopes()) {
      const walker = document.createTreeWalker(r, NodeFilter.SHOW_ELEMENT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const sr = shadowOf(n);
        if (sr && !sheets.has(sr)) (dirty.add(n), (found = true));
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
    if (!active || !t || t.tagName !== "IMG") return;
    const ctx = info.get(t);
    if (ctx && ctx.plain && applied.has(t) && !dirty.has(t)) {
      const image = P.imageJob(t, ctx, state);
      if (image) handleImage({ el: t, image, cs: null });
      else settleImage(t, applied.get(t), 0, null);
    } else {
      dirty.add(t);
      scheduleFlush(100);
    }
    scheduleGrids();
  }

  function scheduleGrids() {
    clearTimeout(gridTimer);
    gridTimer = setTimeout(updateGrids, 200);
  }

  function updateGrids() {
    if (!active || !document.body || settings.preserveImageGrids === false) return;
    const next = P.computeImageGrids([...scopes()], info, C);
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
    rawAll();
    const result = D.authoredTheme(document, window, darkQuery.matches) ||
      (stage === 0 ? D.estimateFromStyle(document, window, T, C) : D.estimateAfterLayout(document, window, T, C));
    if (stage === 1) locked = true;
    if (result) verdict = result;
    apply();
  }

  function startDetection() {
    if (!isTop) return;
    const start = () => {
      detect(0);
      requestAnimationFrame(() => requestAnimationFrame(() => detect(1)));
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
    else start();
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
