(function (root) {
  "use strict";

  const SVGNS = "http://www.w3.org/2000/svg";
  const colorRe = (flags) => new RegExp(root.ADMColor.COLOR_SRC, flags);
  const T_LUM = 0.375;
  const DEPTH_CUE = 0.22;
  const SURFACE_STEP = 0.06;
  const SURFACE_MAX = 0.28;

  // Element quirks table recovered from WebCore's axCustomColorModeElementQuirks (P = preserve, F = force).
  const QUIRKS = [
    ["P", "", "", "shopify-google-pay-button"],
    ["P", "amazon.*", "", "div[data-actor-behavior-id='return-code-details-actor-behavior'], div.return-label-main-view"],
    ["F", "caterpillar.com", "", ".logo img"],
    ["P", "deere.*", "", "img[alt='John Deere logo']"],
    ["P", "etrade.com", "", "div.enav-nav-body"],
    ["F", "etrade.com", "", "#UDPETLogo img"],
    ["P", "ford.*", "", "nav.header__navbar"],
    ["F", "gillette.com", "", "[data-action-detail='header : logo'] img"],
    ["P", "heineken.com", "", "header.header3-br2"],
    ["P", "hermes.com", "", "header.header-container"],
    ["P", "lego.com", "", "[data-test='header-logo']"],
    ["P", "mcdonalds.com", "", "nav .cmp-image__image"],
    ["P", "nivea.*", "", "[title='logo'] *, [alt='NIVEA logo']"],
    ["P", "nivea-afrique.com", "", "[title='logo'] *, [alt='NIVEA logo']"],
    ["P", "nivea-ir.com", "", "[title='logo'] *, [alt='NIVEA logo']"],
    ["P", "nivea-me.com", "", "[title='logo'] *, [alt='NIVEA logo']"],
    ["P", "niveausa.com", "", "[title='logo'] *, [alt='NIVEA logo']"],
    ["P", "samsung.com", "/", "div.nv00-gnb-v4__wrap"],
    ["P", "samsung.com", "/us/", "div.nv00-gnb-v4__wrap"],
    ["P", "ups.com", "", ".icon-logo img"],
    ["F", "wikipedia.org", "", "img.mw-logo-wordmark"],
  ];

  function domainMatches(domain, host) {
    if (!domain) return true;
    const h = host.toLowerCase();
    if (domain.endsWith(".*")) {
      const labels = h.split(".");
      const name = domain.slice(0, -2);
      const i = labels.lastIndexOf(name);
      if (i < 0) return false;
      const suffix = labels.slice(i + 1);
      return suffix.length >= 1 && suffix.length <= 2 && suffix.every((l) => l.length <= 3 || suffix.length === 1);
    }
    return h === domain || h.endsWith("." + domain);
  }

  function quirkSelectors(loc, userQuirks) {
    const force = [];
    const preserve = [];
    for (const [kind, domain, path, selector] of QUIRKS) {
      if (!domainMatches(domain, loc.hostname)) continue;
      if (path && path !== loc.pathname) continue;
      (kind === "F" ? force : preserve).push(selector);
    }
    const user = userQuirks && userQuirks[loc.hostname];
    if (user && user.force) force.push(user.force);
    if (user && user.preserve) preserve.push(user.preserve);
    const safe = (list) => list.filter((sel) => {
      try {
        document.createDocumentFragment().querySelector(sel);
        return true;
      } catch (e) {
        return false;
      }
    }).join(", ");
    const names = preserve.every((sel) => /^[a-z][a-z0-9-]*$/.test(sel)) ? new Set(preserve) : null;
    return { force: safe(force), preserve: safe(preserve), preserveTags: names };
  }

  const matches = (el, sel) => {
    if (!sel) return false;
    try {
      return el.matches(sel);
    } catch (e) {
      return false;
    }
  };

  function splitTop(value) {
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && !depth) out.push(value.slice(start, i).trim()), (start = i + 1);
    }
    out.push(value.slice(start).trim());
    return out.filter(Boolean);
  }

  const NO_LAYERS = Object.freeze([]);
  const TRANSPARENT = Object.freeze([0, 0, 0, 0]);

  function layers(cs) {
    const value = cs.backgroundImage;
    if (!value || value === "none") return NO_LAYERS;
    const images = splitTop(value);
    const sizes = splitTop(cs.backgroundSize || "auto");
    const repeats = splitTop(cs.backgroundRepeat || "repeat");
    return images.map((img, i) => {
      const rep = (repeats[i % repeats.length] || "repeat").split(/\s+/);
      const rx = rep[0] === "repeat-x" ? "repeat" : rep[0] === "repeat-y" ? "no-repeat" : rep[0];
      const ry = rep[0] === "repeat-x" ? "no-repeat" : rep[0] === "repeat-y" ? "repeat" : rep[1] || rep[0];
      const url = /^url\(/.test(img) ? img.replace(/^url\(\s*["']?|["']?\s*\)$/g, "") : null;
      return { image: img, url, gradient: !url && /gradient\(/.test(img), size: sizes[i % sizes.length] || "auto", rx, ry };
    }).filter((l) => l.url || l.gradient);
  }

  // With CSS defaults (repeat, auto) any raster background counts as filling its box.
  function fillsBox(layer, isGradient) {
    const repeating = (r) => r === "repeat" || r === "round";
    if (layer.size === "cover") return true;
    if (layer.size === "contain") return repeating(layer.rx) && repeating(layer.ry);
    const parts = layer.size.split(/\s+/);
    const axis = (v, r) => repeating(r) || (/%$/.test(v) && parseFloat(v) >= 100) || (v === "auto" && isGradient);
    return axis(parts[0], layer.rx) && axis(parts[1] || "auto", layer.ry);
  }

  const isSvgUrl = (url) => /^data:image\/svg/i.test(url) || /\.svgz?([?#]|$)/i.test(url);

  function rasterFillsBox(ls) {
    return ls.some((l) => l.url && !isSvgUrl(l.url) && (l.size === "contain" || fillsBox(l, false)));
  }

  function gradientStops(layer, C) {
    return (layer.image.match(colorRe("g")) || []).map(C.parse).filter(Boolean);
  }

  function gradientMean(ls, C) {
    const layer = ls.find((l) => l.gradient && fillsBox(l, true));
    if (!layer) return null;
    const stops = gradientStops(layer, C);
    if (!stops.length) return null;
    return stops.reduce((s, c) => s + C.luminance(c), 0) / stops.length;
  }

  function shadowParts(value) {
    if (!value || value === "none") return [];
    return splitTop(value).map((part) => {
      const color = (part.match(colorRe("")) || [null])[0];
      const lengths = part.replace(colorRe(""), "").match(/-?[\d.]+px/g) || [];
      return { part, color, inset: /\binset\b/.test(part), lengths: lengths.map(parseFloat) };
    });
  }

  // A non-inset dark shadow (luminance <= 0.22) marks a raised surface.
  function hasElevationSignal(shadows, filter, C) {
    for (const s of shadows) {
      if (s.inset || !s.color) continue;
      const [x = 0, y = 0, blur = 0] = s.lengths;
      if ((x || y || blur) && C.luminance(C.parse(s.color)) <= DEPTH_CUE) return true;
    }
    const drop = filter === "none" ? null : /drop-shadow\(([^()]*(\([^()]*\))?[^()]*)\)/.exec(filter);
    if (drop) {
      const c = C.parse((drop[1].match(colorRe("")) || [""])[0]);
      if (c && C.luminance(c) <= DEPTH_CUE) return true;
    }
    return false;
  }

  const FORM_TAGS = new Set(["INPUT", "BUTTON", "SELECT", "TEXTAREA"]);
  const SVG_COLORS = [["fill", "authFill", "paintFill"], ["stroke", "authStroke", "paintStroke"]];
  const NORMAL_SCHEME = { colorScheme: "normal" };
  const scheme = { colorScheme: "normal" };

  function setColor(decls, prop, value, N, C) {
    const c = C.parse(value);
    if (c && c[3] > 0) decls[prop] = C.format(N(c));
  }

  function borderColors(cs, decls, N, C) {
    if (cs.borderStyle === "none") return;
    if (cs.borderTopStyle !== "none" && parseFloat(cs.borderTopWidth)) setColor(decls, "border-top-color", cs.borderTopColor, N, C);
    if (cs.borderRightStyle !== "none" && parseFloat(cs.borderRightWidth)) setColor(decls, "border-right-color", cs.borderRightColor, N, C);
    if (cs.borderBottomStyle !== "none" && parseFloat(cs.borderBottomWidth)) setColor(decls, "border-bottom-color", cs.borderBottomColor, N, C);
    if (cs.borderLeftStyle !== "none" && parseFloat(cs.borderLeftWidth)) setColor(decls, "border-left-color", cs.borderLeftColor, N, C);
  }

  function colorfulSvg(svg, C) {
    const seen = new Set();
    for (const node of [svg, ...svg.querySelectorAll("*")]) {
      const cs = getComputedStyle(node);
      for (const v of node.localName === "stop" ? [cs.stopColor] : [cs.fill, cs.stroke]) {
        const c = C.parse((v && v.match(colorRe("")) || [""])[0]);
        if (!c || !c[3] || C.oklchChroma(c) < 0.05) continue;
        seen.add(C.format(C.q8([c[0], c[1], c[2], 1])));
        if (seen.size > 3) return true;
      }
    }
    return false;
  }

  function svgWithOpaqueBackdrop(svg, C) {
    const r = svg.getBoundingClientRect();
    if (r.width <= 0.4 * innerWidth || r.height <= 0.4 * innerHeight) return false;
    const first = svg.firstElementChild;
    if (!first || first.localName !== "rect") return false;
    const w = first.getAttribute("width");
    const fill = C.parse(getComputedStyle(first).fill);
    return !!fill && fill[3] >= 1 && (w === "100%" || first.getBoundingClientRect().width >= r.width - 1);
  }

  function docRect(el, box) {
    const b = box || el.getBoundingClientRect();
    const sx = scrollX;
    const sy = scrollY;
    return { x1: b.left + sx, y1: b.top + sy, x2: b.right + sx, y2: b.bottom + sy };
  }

  function composedParent(n) {
    return n.parentNode && n.parentNode.host ? n.parentNode.host : n.parentNode;
  }

  function precedes(a, b) {
    if (a === b) return false;
    const pos = a.compareDocumentPosition(b);
    if (!(pos & 1)) return !!(pos & 4);
    for (let n = composedParent(b); n; n = composedParent(n)) if (n === a) return true;
    return false;
  }

  function rootContext(settings, C) {
    const white = [1, 1, 1, 1];
    return {
      filtered: false,
      b: settings.whitePoint,
      preserve: false,
      authColor: null,
      paintColor: null,
      authFill: null,
      paintFill: null,
      authStroke: null,
      paintStroke: null,
      backdrop: null,
      under: C.neutralize(white, settings.strength, settings.whitePoint),
      elevated: false,
      positioned: false,
    };
  }

  function makeState(settings, C, doc, systemDark) {
    return {
      quirks: quirkSelectors(doc.location, settings.quirks),
      meta: root.ADMDetect.metaScheme(doc),
      systemDark,
      elevated: new Map(),
      swatches: new Map(),
      removeSet: null,
      backdrops: new Map(),
      bands: new Map(),
      dead: 0,
      sweepAt: 2048,
      epoch: 0,
      paint: new WeakMap(),
      pendingText: [],
      normalOptOut: root.ADMDetect.elementOptOut(NORMAL_SCHEME, root.ADMDetect.metaScheme(doc), systemDark),
      root: doc.documentElement,
      body: doc.body,
      settings,
    };
  }

  function emitIfChanged(decls, prop, authored, painted, parentPaint) {
    if (!authored || !painted) return;
    const a = root.ADMColor.format(authored);
    const p = root.ADMColor.format(painted);
    if (p !== a || (parentPaint && root.ADMColor.format(parentPaint) !== p)) decls[prop] = p;
  }

  // Port of adjustStyleInternal: the filter is inherited, dropped on dark surfaces, re-set on light ones.
  function adjustElement(el, cs, pctx, state, C, textNode) {
    const S = state.settings;
    const ctx = { ...pctx };
    const decls = {};
    const tag = el.tagName;
    const svg = el.namespaceURI === SVGNS;
    const isRoot = el === state.root;
    const isBody = el === state.body;
    const N = (c, b = ctx.b) => C.neutralize(c, S.strength, b);
    ctx.forced = false;
    const position = cs.position;
    const filter = cs.filter || "none";
    const blend = cs.mixBlendMode;
    const opacity = parseFloat(cs.opacity);
    const boxShadows = shadowParts(cs.boxShadow);
    let box = null;
    stackingInfo(el, cs, pctx, ctx, isRoot, state, position, opacity, filter, blend);
    ctx.elevated = hasElevationSignal(boxShadows, filter, C);
    ctx.positioned = position === "absolute" || position === "fixed" || position === "sticky";

    const ls = layers(cs);
    const bg = C.parse(cs.backgroundColor) || TRANSPARENT;
    const clipText = /text/.test(cs.backgroundClip || "");
    scheme.colorScheme = cs.colorScheme;
    const schemeOptOut = scheme.colorScheme === "normal" ? state.normalOptOut : root.ADMDetect.elementOptOut(scheme, state.meta, state.systemDark);
    const optOut = schemeOptOut || (tag === "INPUT" && el.type === "color");

    if (optOut) {
      ctx.filtered = false;
    } else if (pctx.preserve || (state.quirks.preserveTags ? state.quirks.preserveTags.has(el.localName) : matches(el, state.quirks.preserve))) {
      ctx.filtered = false;
      ctx.preserve = true;
    } else if (tag === "CANVAS" || tag === "VIDEO" || (svg && el.localName === "mask")) {
      ctx.filtered = false;
    } else if (!clipText) {
      let decided = false;
      const hasImage = ls.length > 0;
      if (!isRoot) {
        if (rasterFillsBox(ls)) (ctx.filtered = false), (decided = true);
        else if (bg[3] > 0 || hasImage) {
          const r = box || (box = el.getBoundingClientRect());
          if ((r.width > 0 && r.width < 8) || (r.height > 0 && r.height < 8)) decided = true;
        }
      }
      if (!decided) {
        if (bg[3] > 0) {
          const L = C.luminance(bg);
          if (L < T_LUM && bg[3] >= 0.5 && !darkControlStaysFiltered(el, bg, pctx, S, C)) ctx.filtered = false;
          else if ((bg[3] >= 0.85 && !pctx.inContainer) || isRoot) ctx.filtered = true;
        } else {
          const g = S.gradientCheck === false ? null : gradientMean(ls, C);
          if (g !== null && g < T_LUM) ctx.filtered = false;
          else if (rasterFillsBox(ls)) ctx.filtered = false;
          else if (isRoot) ctx.filtered = true;
        }
      }
    }
    if (svg && el.localName === "svg" && !(el.parentElement && el.parentElement.namespaceURI === SVGNS) && ctx.filtered) {
      if (colorfulSvg(el, C) || svgWithOpaqueBackdrop(el, C)) ctx.filtered = false;
    }
    if (state.removeSet && state.removeSet.has(el)) ctx.filtered = false;
    else if (state.swatches && bg[3] === 1 && !ls.length) collectSwatch(el, cs, tag, state, filter, bg);
    if (!optOut && !ctx.preserve && matches(el, state.quirks.force)) (ctx.filtered = true), (ctx.forced = true);
    ctx.ownOpaqueBg = bg[3] >= 0.85 && !(ls.length && ls.some((l) => l.url)) ? bg : null;
    ctx.opaqueBg = ctx.ownOpaqueBg || pctx.opaqueBg;
    ctx.filteredBefore = ctx.filtered;
    const container = state.containers && state.containers.has(el);
    ctx.inContainer = pctx.inContainer || container;
    if (container) ctx.filtered = false;
    const overlay = blend === "difference" && position === "fixed" && differenceOverlay(el, cs, ls, bg, C, filter);

    if (ctx.filtered && ctx.elevated && (ctx.positioned || pctx.positioned || !FORM_TAGS.has(tag))) {
      const rect = docRect(el, box || (box = el.getBoundingClientRect()));
      if (rect.x2 - rect.x1 >= 1 && rect.y2 - rect.y1 >= 1) {
        state.elevated.set(el, rect);
        let hits = 0;
        for (const [other, r] of state.elevated) {
          if (other === el || !(r.x1 < rect.x2 && rect.x1 < r.x2 && r.y1 < rect.y2 && rect.y1 < r.y2)) continue;
          if (!other.isConnected) state.elevated.delete(other);
          else if (precedes(other, el)) hits++;
        }
        ctx.b = Math.min(S.whitePoint + Math.min(1 + hits, 2) * SURFACE_STEP, SURFACE_MAX);
      }
    } else if (state.elevated.size) state.elevated.delete(el);

    const pinned = container ? state.containers.get(el) : null;
    const paintBg = pinned || (ctx.filtered && bg[3] > 0 ? N(bg) : bg);
    const color = cs.color;
    if (ctx.filtered) {
      if (bg[3] > 0) decls["background-color"] = C.format(paintBg);
      if (ls.length && ls.some((l) => l.gradient)) {
        decls["background-image"] = splitTop(cs.backgroundImage).map((img) => (/gradient\(/.test(img) ? C.mapColors(img, (c) => N(c)) : img)).join(", ");
      }
      borderColors(cs, decls, N, C);
      let paint = cs.textDecorationColor;
      if (paint !== color) setColor(decls, "text-decoration-color", paint, N, C);
      if ((paint = cs.columnRuleColor) !== color) setColor(decls, "column-rule-color", paint, N, C);
      if ((paint = cs.textEmphasisColor) !== color) setColor(decls, "text-emphasis-color", paint, N, C);
      if ((paint = cs.webkitTextStrokeColor) !== color) setColor(decls, "-webkit-text-stroke-color", paint, N, C);
      const textShadow = cs.textShadow;
      if (textShadow && textShadow !== "none") decls["text-shadow"] = C.mapColors(textShadow, (c) => N(c));
      if (S.neutralizeBlendModes !== false && blend && blend !== "normal") decls["mix-blend-mode"] = "normal";
      if (svg) {
        setColor(decls, "stop-color", cs.stopColor, N, C);
        setColor(decls, "flood-color", cs.floodColor, N, C);
        setColor(decls, "lighting-color", cs.lightingColor, N, C);
      }
    }
    if (overlay) decls["background-color"] = "transparent";
    else if (container && state.containers.get(el)) decls["background-color"] = C.format(state.containers.get(el));
    if (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) {
      const c = C.parse(cs.outlineColor);
      if (c && (ctx.filtered || pctx.filtered)) decls["outline-color"] = C.format(N(c, ctx.filtered ? ctx.b : pctx.b));
    }
    const shadows = boxShadows;
    const raised = ctx.filtered && paintBg[3] >= 1 && (ctx.elevated || pctx.elevated) && (ctx.positioned || pctx.positioned || !FORM_TAGS.has(tag));
    if ((ctx.filtered && shadows.length) || raised) {
      const out = shadows.map((s) => {
        const c = s.color && C.parse(s.color);
        if (!c || !ctx.filtered) return s.part;
        const [x = 0, y = 0, blur = 0] = s.lengths;
        if ((x || y || blur) && C.luminance(c) <= DEPTH_CUE) return s.part;
        return s.part.replace(s.color, C.format(N(c)));
      });
      if (raised && (S.surfaceDepthMode === undefined || S.surfaceDepthMode >= 2)) {
        const [h, sat] = C.toHsl(paintBg);
        out.push(`inset 0 0 0 1px ${C.format(C.fromHsl(h, sat, 0.235, 1))}`);
      }
      if (out.length) decls["box-shadow"] = out.join(", ");
    }

    let own = recordOwnBackdrop(cs, pctx, ctx, ls, bg, paintBg, clipText, isRoot || isBody, N, C, opacity);
    if (tag === "IMG" || tag === "CANVAS" || tag === "VIDEO" || (tag === "INPUT" && el.type === "image")) own = { c0: null, c1: null, flag0: true, flag1: false };
    if (own && own.flag1 === undefined) own.flag1 = !own.flag0 && ctx.filtered;
    if (own && pinned) own.c1 = null;
    setBackdrop(state, el, own ? { ...own, rect: docRect(el, box), el } : null);
    ctx.backdrop = own || pctx.backdrop;

    const authColor = C.parse(color);
    if (authColor) {
      const paint = ctx.filtered ? N(authColor) : authColor;
      const text = S.adjustTextLegibility === false ? null : textNode === undefined ? directText(el) : textNode;
      if (text) state.pendingText.push({ el, text, authColor, paint, decls, ctx });
      emitIfChanged(decls, "color", authColor, paint, pctx.paintColor);
      ctx.authColor = authColor;
      ctx.paintColor = paint;
      const fillValue = cs.webkitTextFillColor;
      if (fillValue !== color) {
        const fillText = C.parse(fillValue);
        if (fillText && fillText[3] > 0) decls["-webkit-text-fill-color"] = C.format(ctx.filtered ? N(fillText) : fillText);
      }
    }
    if (svg) {
      for (const [prop, ak, pk] of SVG_COLORS) {
        const v = cs[prop];
        const c = C.parse((v.match(colorRe("")) || [""])[0]);
        if (!c) continue;
        let paint = ctx.filtered ? N(c) : c;
        if (v === color && ctx.paintColor) paint = ctx.paintColor;
        if (!C.parse(v)) {
          if (ctx.filtered) decls[prop] = C.mapColors(v, () => paint);
        } else emitIfChanged(decls, prop, c, paint, pctx[pk]);
        ctx[ak] = c;
        ctx[pk] = paint;
      }
    }
    if (isRoot && ctx.filtered) {
      if (bg[3] === 0 && !(document.body && (C.parse(getComputedStyle(document.body).backgroundColor) || [0])[3] > 0)) {
        decls["background-color"] = C.format(N([1, 1, 1, 1]));
      }
    }

    let image = null;
    if (S.adjustImages !== false && (tag === "IMG" || (tag === "INPUT" && el.type === "image"))) {
      const url = el.currentSrc || el.src;
      if (url && !/^blob:/.test(url)) image = { kind: "content", url, forced: ctx.forced, filtered: ctx.filtered };
    } else if (S.adjustImages !== false && ctx.filtered && !ctx.preserve && ls.length) {
      const layer = ls.find((l) => l.url);
      if (layer) image = { kind: "background", url: new URL(layer.url, document.baseURI).href, layer, forced: ctx.forced, svg: isSvgUrl(layer.url) };
    }
    ctx.plain = bg[3] === 0 && !ls.length && !ctx.elevated;
    return { decls, ctx, image };
  }

  function imageJob(el, ctx, state) {
    if (state.settings.adjustImages === false) return null;
    const old = state.backdrops.get(el);
    if (old) setBackdrop(state, el, { c0: old.c0, c1: old.c1, flag0: old.flag0, flag1: old.flag1, rect: docRect(el), el });
    const url = el.currentSrc || el.src;
    return url && !/^blob:/.test(url) ? { kind: "content", url, forced: ctx.forced, filtered: ctx.filtered } : null;
  }

  // Safari samples the first line box's corners; three of four must hit the same backdrop.
  const BAND = 256;

  function setBackdrop(state, el, entry) {
    const old = state.backdrops.get(el);
    if (old) (old.dead = true), state.dead++;
    if (!entry) {
      if (old) state.backdrops.delete(el);
      return;
    }
    state.backdrops.set(el, entry);
    for (let b = Math.floor(entry.rect.y1 / BAND), last = Math.floor(entry.rect.y2 / BAND); b <= last; b++) {
      const band = state.bands.get(b);
      if (band) band.push(entry);
      else state.bands.set(b, [entry]);
    }
  }

  // Replaced and removed elements leave dead entries behind; drop them once they outnumber the live ones.
  function sweep(state) {
    if (state.backdrops.size + state.elevated.size > state.sweepAt) {
      for (const [el, entry] of state.backdrops) if (!el.isConnected) (entry.dead = true), state.dead++, state.backdrops.delete(el);
      for (const el of state.elevated.keys()) if (!el.isConnected) state.elevated.delete(el);
      state.sweepAt = Math.max(2048, 2 * (state.backdrops.size + state.elevated.size));
    }
    if (state.dead < 512 || state.dead < state.backdrops.size) return;
    for (const [key, band] of state.bands) {
      let n = 0;
      for (let i = 0; i < band.length; i++) if (!band[i].dead) band[n++] = band[i];
      band.length = n;
      if (!n) state.bands.delete(key);
    }
    state.dead = 0;
  }

  // CSS painting order: stacking contexts, then layers (negative z, blocks, floats, inline, z auto/0, positive z).
  const isSet = (v) => v && v !== "none";

  function stackingInfo(el, cs, pctx, ctx, isRoot, state, position, opacity, filter, blend) {
    const zIndex = cs.zIndex;
    const display = cs.display;
    const z = zIndex === "auto" ? null : parseInt(zIndex, 10) || 0;
    const positioned = position !== "static";
    const sc = isRoot || (positioned && z !== null) || position === "fixed" || position === "sticky" || (pctx.flexLike && z !== null) ||
      opacity < 1 || isSet(cs.transform) || isSet(filter) || isSet(cs.perspective) || isSet(cs.clipPath) ||
      isSet(cs.maskImage) || cs.isolation === "isolate" || (blend && blend !== "normal") ||
      /paint|layout|strict|content/.test(cs.contain || "") || /transform|opacity|filter|z-index/.test(cs.willChange || "");
    const atomic = sc || positioned;
    const rank = atomic ? (z !== null && z < 0 ? 0 : z > 0 ? 5 : 4) : cs.float !== "none" ? 2 : /^inline/.test(display) ? 3 : 1;
    const painter = isRoot ? null : atomic ? pctx.realSC : pctx.paintRoot;
    const old = state.paint.get(el);
    if (!old || old.painter !== painter || old.rank !== rank || old.z !== (z || 0) || old.atomic !== atomic) {
      state.paint.set(el, { painter, rank, z: z || 0, atomic });
      if (old) state.epoch++;
    }
    ctx.realSC = sc ? el : pctx.realSC;
    ctx.paintRoot = atomic ? el : pctx.paintRoot;
    ctx.display = display;
    ctx.flexLike = /flex|grid/.test(display || "");
  }

  function paintChain(el, state) {
    const out = [];
    for (let x = el; x && out.length < 64; ) {
      out.push(x);
      const p = state.paint.get(x);
      x = p ? p.painter : null;
    }
    return out;
  }

  function chainOf(x, state, chains) {
    let c = chains.get(x);
    if (!c) {
      const list = paintChain(x, state);
      chains.set(x, (c = { list, set: new Set(list) }));
    }
    return c;
  }

  function paintsBefore(a, b, state, bIsText, chains) {
    if (a === b) return true;
    const pa0 = state.paint.get(a);
    const pb0 = state.paint.get(b);
    if (!pa0 || !pb0) return precedes(a, b);
    const ca = chainOf(a, state, chains).list;
    const cb = chainOf(b, state, chains).list;
    const inB = chainOf(b, state, chains).set;
    const ia = ca.findIndex((x) => inB.has(x));
    if (ia < 0) return precedes(a, b);
    const S = ca[ia];
    if (S === a) return true;
    const ib = cb.indexOf(S);
    const pa = ca[ia - 1] || a;
    const ka = state.paint.get(pa);
    let pb = ib > 0 ? cb[ib - 1] : b;
    let kb = state.paint.get(pb);
    if (S === b) {
      if (!bIsText) return false;
      pb = b;
      kb = { rank: 3, z: 0 };
    } else if (bIsText && pb === b && !pb0.atomic) kb = { rank: 3, z: 0 };
    if (ka.rank !== kb.rank) return ka.rank < kb.rank;
    if ((ka.rank === 0 || ka.rank === 5) && ka.z !== kb.z) return ka.z < kb.z;
    return pa === pb || precedes(pa, pb);
  }

  function directText(el) {
    for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /\S/.test(n.data)) return n;
    return null;
  }

  // Like Safari, text backdrops are resolved after every backdrop of the pass has been recorded.
  function finishText(state, C) {
    for (const t of state.pendingText) {
      const bd = textBackdrop(t.el, t.text, state, C);
      if (!bd) continue;
      const fixed = C.correctTextColor(t.paint, t.authColor, bd);
      if (C.format(fixed) === C.format(t.paint)) continue;
      t.decls.color = C.format(fixed);
      t.ctx.paintColor = fixed;
    }
    state.pendingText = [];
  }

  function textBackdrop(el, text, state, C) {
    if (!state.backdrops.size) return null;
    const range = state.range || (state.range = document.createRange());
    range.selectNodeContents(text);
    const r = range.getClientRects()[0];
    if (!r || !r.width || !r.height) return null;
    return dominantBackdrop(r, el, state, C, false);
  }

  function dominantBackdrop(r, el, state, C, excludeSelf) {
    const sx = scrollX;
    const sy = scrollY;
    let x1 = r.left + sx, y1 = r.top + sy, x2 = r.right + sx, y2 = r.bottom + sy;
    if (x2 - x1 > 4 && y2 - y1 > 4) (x1 += 2), (y1 += 2), (x2 -= 2), (y2 -= 2);
    // Paint order only changes when an element is restyled, so comparisons are shared until then.
    if (state.cacheEpoch !== state.epoch) (state.chains = new Map()), (state.order = new Map()), (state.cacheEpoch = state.epoch);
    const chains = state.chains;
    const under = new Map();
    const keys = [];
    const picks = [];
    const counts = [];
    let row = NaN;
    let near = NO_LAYERS;
    for (let corner = 0; corner < 4; corner++) {
      const px = corner & 1 ? x2 : x1;
      const py = corner < 2 ? y1 : y2;
      if (Math.floor(py / BAND) !== row) {
        row = Math.floor(py / BAND);
        near = (state.bands.get(row) || NO_LAYERS).filter((e) => !(e.dead || e.rect.x2 < x1 || e.rect.x1 > x2 || e.rect.y2 < y1 || e.rect.y1 > y2));
      }
      let best = null;
      for (const e of near) {
        const b = e.rect;
        if (e.dead || px < b.x1 || px > b.x2 || py < b.y1 || py > b.y2) continue;
        const other = e.el;
        let below = under.get(other);
        if (below === undefined) {
          if (!other.isConnected) {
            (e.dead = true), state.dead++, state.backdrops.delete(other);
            continue;
          }
          below = !(excludeSelf && other === el) && paintsBefore(other, el, state, !excludeSelf, chains);
          under.set(other, below);
        }
        if (!below) continue;
        if (!best || ordered(best.el, other, state, chains)) best = e;
      }
      if (!best || !(best.c0 || best.flag0)) continue;
      if (best.vote === undefined) best.vote = `${best.c0 ? C.format(best.c0) : "-"}|${best.c1 ? C.format(best.c1) : "-"}|${best.flag0}|${best.flag1}`;
      const at = keys.indexOf(best.vote);
      if (at < 0) keys.push(best.vote), picks.push(best), counts.push(1);
      else counts[at]++;
    }
    let win = -1;
    for (let i = 0; i < counts.length; i++) if (win < 0 || counts[i] > counts[win]) win = i;
    return win >= 0 && counts[win] >= 3 ? picks[win] : null;
  }

  function ordered(a, b, state, chains) {
    let known = state.order.get(a);
    if (!known) state.order.set(a, (known = new Map()));
    let v = known.get(b);
    if (v === undefined) known.set(b, (v = paintsBefore(a, b, state, false, chains)));
    return v;
  }

  // Port of updateImageBackdrop: an icon on an authored (untransformed) surface keeps its pixels.
  function imageVetoed(el, state, C) {
    if (!state.backdrops.size) return false;
    const bd = dominantBackdrop(el.getBoundingClientRect(), el, state, C, true);
    return !(!bd || (!bd.c0 && !bd.flag0) || bd.flag1);
  }

  const CONTROL_INPUTS = new Set(["button", "submit", "reset", "image"]);

  function darkControlStaysFiltered(el, bg, pctx, S, C) {
    const tag = el.tagName;
    const role = (el.getAttribute("role") || "").toLowerCase() === "button";
    const control = tag === "BUTTON" || (tag === "INPUT" && CONTROL_INPUTS.has(el.type)) || (tag === "A" && el.hasAttribute("href")) || (tag === "LABEL" && el.control) || role;
    if (!control) return false;
    const r = el.getBoundingClientRect();
    if (r.width > 400 || r.height > 400) return false;
    for (const img of el.querySelectorAll("img")) if (!isSvgUrl(img.currentSrc || img.src)) return false;
    const P = pctx.opaqueBg || [1, 1, 1, 1];
    const Lb = C.luminance(bg);
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return ratio(Lb, C.luminance(C.neutralize(P, S.strength, S.whitePoint))) < ratio(Lb, C.luminance(P));
  }

  function differenceOverlay(el, cs, ls, bg, C, filter) {
    if (el.children.length || (el.textContent || "").trim()) return false;
    if (ls.length || (cs.maskImage && cs.maskImage !== "none") || filter !== "none") return false;
    if (!(bg[3] > 0) || C.luminance(bg) < T_LUM) return false;
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    return w * h >= 0.8 * innerWidth * innerHeight;
  }

  const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "EMBED", "OBJECT", "INPUT", "SELECT", "TEXTAREA", "svg"]);

  function collectSwatch(el, cs, tag, state, filter, bg) {
    if (REPLACED.has(tag) || el.firstElementChild || (el.textContent || "").trim()) return;
    if ((cs.maskImage && cs.maskImage !== "none") || filter !== "none" || (cs.clipPath && cs.clipPath !== "none")) return;
    const r = el.getBoundingClientRect();
    const lo = Math.min(r.width, r.height);
    const hi = Math.max(r.width, r.height);
    if (lo < 12 || hi > 64 || hi / lo > 1.25) return;
    const parent = el.parentElement;
    const key = (parent && parent.parentElement) || parent;
    if (!key) return;
    if (!state.swatches.has(key)) state.swatches.set(key, []);
    state.swatches.get(key).push({ el, color: root.ADMColor.format(bg) });
  }

  // Port of updateImageGrids (findings-grids.md): runs of same-size cards whose images paint at different sizes.
  function computeImageGrids(roots, info, C) {
    const VQ = (innerWidth * innerHeight) / 4;
    const light = (c) => !!c && C.luminance(c) >= T_LUM;
    const own = (el) => (info.get(el) || {}).ownOpaqueBg || null;
    const above = (el) => {
      for (let a = el.parentElement; a; a = a.parentElement) if (own(a)) return own(a);
      return null;
    };
    const found = new Map();
    const cards = new Map();
    for (const r of roots) {
      for (const img of r.querySelectorAll("img")) {
        const w = Math.round(img.offsetWidth);
        const h = Math.round(img.offsetHeight);
        if (w < 24 || h < 24 || w * h < 4096 || w * h > VQ) continue;
        if (img.closest("header") || isSvgUrl(img.currentSrc || img.src)) continue;
        const card = pathACard(img, own, light);
        if (card) {
          const [pw, ph] = paintedSize(img);
          const prev = cards.get(card);
          if (!prev) {
            const f = info.get(card) || {};
            cards.set(card, { card, kw: Math.round(card.offsetWidth), kh: Math.round(card.offsetHeight), pw, ph, light: light(own(card)), filtered: !!f.filteredBefore });
          } else if (pw * ph > prev.pw * prev.ph) Object.assign(prev, { pw, ph });
          continue;
        }
        const k = pathBContainer(img, own, light, above);
        if (k) found.set(k, above(k));
      }
    }
    const list = [...cards.values()].sort((a, b) => a.kw - b.kw || a.kh - b.kh);
    for (let i = 0; i < list.length; ) {
      let j = i;
      while (j < list.length && list[j].kw === list[i].kw && list[j].kh === list[i].kh) j++;
      if (j - i >= 2) publishBucket(list.slice(i, j), found, light, above);
      i = j;
    }
    return found;
  }

  function pathACard(img, own, light) {
    const ics = getComputedStyle(img);
    if (ics.visibility === "hidden" || parseFloat(ics.opacity) === 0) return null;
    let sum = 0;
    let rounded = null;
    let card = null;
    for (let a = img.parentElement; a && sum < 8; a = a.parentElement) {
      if (light(own(a))) {
        card = a;
        break;
      }
      if (!rounded && parseFloat(getComputedStyle(a).borderTopLeftRadius) > 0) rounded = a;
      sum += /^(A|P|OL|UL|SPAN)$/.test(a.tagName) ? 0.5 : 1;
    }
    card = card || rounded;
    if (!card || card === document.documentElement || card === document.body) return null;
    const cw = Math.round(card.offsetWidth);
    const ch = Math.round(card.offsetHeight);
    if (cw < 80 || ch < 80 || cw * ch > (innerWidth * innerHeight) / 4) return null;
    return containerMatchesImage(img, card) ? null : card;
  }

  function pathBContainer(img, own, light, above) {
    if (!imageOpaque(img)) return null;
    for (const sib of [img.previousElementSibling, img.nextElementSibling]) if (sib && !(sib.tagName === "DIV" && !sib.firstChild)) return null;
    if (!light(above(img))) return null;
    const wrap = (el) => !!el && /^(DIV|A|SPAN)$/.test(el.tagName) && el.namespaceURI === "http://www.w3.org/1999/xhtml";
    let K = img.parentElement;
    if (!wrap(K)) return null;
    while (!K.previousElementSibling && !K.nextElementSibling && wrap(K.parentElement)) K = K.parentElement;
    const area = (el) => {
      const b = el.getBoundingClientRect();
      return (Math.ceil(b.right) - Math.floor(b.left)) * (Math.ceil(b.bottom) - Math.floor(b.top));
    };
    if (area(K) >= 3 * area(img) || containerMatchesImage(img, K)) return null;
    if (own(K) && !light(own(K))) return null;
    return light(above(K)) && !paintsBeneath(K) ? K : null;
  }

  function publishBucket(bucket, found, light, above) {
    const count = new Map();
    const ancestors = (el) => {
      const out = [];
      for (let a = el.parentElement; a && out.length < 16; a = a.parentElement) out.push(a);
      return out;
    };
    for (const c of bucket) for (const a of ancestors(c.card)) count.set(a, (count.get(a) || 0) + 1);
    const groups = new Map();
    for (const c of bucket) {
      let best = null;
      let n = 0;
      for (const a of ancestors(c.card)) if (count.get(a) > n) (best = a), (n = count.get(a));
      if (n < 2) continue;
      if (!groups.has(best)) groups.set(best, []);
      groups.get(best).push(c);
    }
    for (const [parent, group] of groups) {
      if (group.length < 2) continue;
      const spread = (k) => Math.max(...group.map((c) => c[k])) - Math.min(...group.map((c) => c[k]));
      const pcs = getComputedStyle(parent);
      const carousel = /auto|scroll/.test(pcs.overflowX) && parent.scrollWidth !== parent.clientWidth;
      if (!(spread("pw") > 2 || spread("ph") > 2 || !group.some((c) => c.light) || carousel)) continue;
      let seed;
      for (const c of group) {
        if (c.light) {
          found.set(c.card, null);
          continue;
        }
        if (!c.filtered) continue;
        if (seed === undefined) seed = above(c.card);
        if (light(seed) && !paintsBeneath(c.card)) found.set(c.card, seed);
      }
    }
  }

  function paintedSize(img) {
    const cs = getComputedStyle(img);
    const cw = img.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const ch = img.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh || cs.objectFit === "fill" || !cs.objectFit) return [Math.round(cw), Math.round(ch)];
    const fit = cs.objectFit;
    let sc = fit === "cover" ? Math.max(cw / nw, ch / nh) : Math.min(cw / nw, ch / nh);
    if (fit === "none") sc = 1;
    if (fit === "scale-down") sc = Math.min(1, sc);
    return [Math.round(nw * sc), Math.round(nh * sc)];
  }

  function containerMatchesImage(img, box) {
    if (!imageOpaque(img)) return false;
    const [pw, ph] = paintedSize(img);
    const cs = getComputedStyle(img);
    const vw = Math.min(pw, img.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const vh = Math.min(ph, img.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
    return Math.abs(Math.round(vw) - Math.round(box.offsetWidth)) <= 2 && Math.abs(Math.round(vh) - Math.round(box.offsetHeight)) <= 2;
  }

  function paintsBeneath(el) {
    let n = 0;
    for (const d of el.querySelectorAll("*")) {
      if (++n > 60) break;
      const cs = getComputedStyle(d);
      if (cs.position !== "static" && parseInt(cs.zIndex, 10) < 0) return true;
    }
    return false;
  }

  function knownOpaqueFormat(url) {
    if (/^data:image\/jpe?g|\.jpe?g([?#]|$)/i.test(url)) return true;
    const entry = performance.getEntriesByName(url)[0];
    return !!(entry && /jpe?g/i.test(entry.contentType || ""));
  }

  const opaque = new WeakMap();

  function imageOpaque(img) {
    const src = img.currentSrc || img.src;
    const known = opaque.get(img);
    if (known && known.src === src) return known.value;
    const value = readOpaque(img, src);
    if (img.complete) opaque.set(img, { src, value });
    return value;
  }

  function readOpaque(img, src) {
    if (!knownOpaqueFormat(src)) return false;
    try {
      const c = new OffscreenCanvas(8, 8);
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0, 8, 8);
      const d = g.getImageData(0, 0, 8, 8).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return false;
      return img.complete && img.naturalWidth > 0;
    } catch (e) {
      return false;
    }
  }

  function finishSwatches(state) {
    const removed = [];
    for (const group of state.swatches.values()) {
      if (new Set(group.map((g) => g.color)).size < 2) continue;
      for (const g of group) removed.push(g.el);
    }
    state.removeSet = new Set(removed);
    state.swatches = null;
    return removed;
  }

  function recordOwnBackdrop(cs, pctx, ctx, ls, bg, paintBg, clipText, rootOrBody, N, C, opacity) {
    if (cs.visibility === "hidden" || opacity < 0.2 || clipText) return null;
    if (!ls.length) {
      if (rootOrBody || !(paintBg[3] >= 0.2)) return null;
      return { c0: paintBg, c1: bg, flag0: !ctx.filtered };
    }
    const imageLayers = ls.filter((l) => l.url && (l.size === "contain" || fillsBox(l, false)));
    const svgOrInverted = imageLayers.some((l) => isSvgUrl(l.url));
    const rasterKept = imageLayers.some((l) => !isSvgUrl(l.url));
    if (rootOrBody) return rasterKept ? { c0: null, c1: null, flag0: !svgOrInverted } : null;
    const grad = ls.find((l) => l.gradient);
    let tint = null;
    let opaqueGrad = false;
    if (grad) {
      const stops = gradientStops(grad, C).map((c) => (ctx.filtered ? N(c) : c));
      const sumA = stops.reduce((s, c) => s + c[3], 0);
      if (stops.length && sumA > 0) {
        tint = [0, 1, 2].map((i) => stops.reduce((s, c) => s + c[i] * c[3], 0) / sumA).concat(sumA / stops.length);
        opaqueGrad = Math.min(...stops.map((c) => c[3])) >= 0.2;
      }
    }
    const flag0 = (rasterKept && !opaqueGrad && !svgOrInverted) || (!svgOrInverted && !ctx.filtered);
    if (imageLayers.length || opaqueGrad) return flag0 ? { c0: null, c1: null, flag0 } : null;
    let c0 = null;
    let c1 = null;
    if (paintBg[3] >= 0.2) {
      c0 = tint ? C.over(tint, paintBg) : paintBg;
      c1 = tint ? null : bg;
    } else if (tint) {
      c0 = C.over(tint, (pctx.backdrop && pctx.backdrop.c0) || pctx.under);
    }
    return c0 ? { c0, c1, flag0 } : null;
  }

  function adjustPseudo(el, pcs, ctx, state, C) {
    const S = state.settings;
    const decls = {};
    let filtered = ctx.filtered;
    const mean = filtered ? gradientMean(layers(pcs), C) : null;
    if (mean !== null && mean < T_LUM) filtered = false;
    const N = (c) => C.neutralize(c, S.strength, ctx.b);
    const color = C.parse(pcs.color);
    if (color) {
      let paint = filtered ? N(color) : color;
      if (S.adjustTextLegibility !== false && /^["']/.test(pcs.content)) {
        const pbg = C.parse(pcs.backgroundColor) || [0, 0, 0, 0];
        const bd = pbg[3] >= 0.2 && parseFloat(pcs.opacity) >= 0.2 ? { c0: filtered ? N(pbg) : pbg, c1: pbg, flag0: !filtered, flag1: filtered } : dominantBackdrop(el.getBoundingClientRect(), el, state, C, false);
        if (bd) paint = C.correctTextColor(paint, color, bd);
      }
      if (C.format(paint) !== C.format(color) || (ctx.paintColor && C.format(ctx.paintColor) !== C.format(paint))) decls.color = C.format(paint);
    }
    if (!filtered) return decls;
    const bg = C.parse(pcs.backgroundColor);
    if (bg && bg[3] > 0) decls["background-color"] = C.format(N(bg));
    if (/gradient\(/.test(pcs.backgroundImage)) decls["background-image"] = C.mapColors(pcs.backgroundImage, N);
    borderColors(pcs, decls, N, C);
    const shadows = shadowParts(pcs.boxShadow);
    if (shadows.length) {
      decls["box-shadow"] = shadows.map((s) => {
        const c = s.color && C.parse(s.color);
        if (!c) return s.part;
        const [x = 0, y = 0, blur = 0] = s.lengths;
        return (x || y || blur) && C.luminance(c) <= DEPTH_CUE ? s.part : s.part.replace(s.color, C.format(N(c)));
      }).join(", ");
    }
    return decls;
  }

  function baseCss(settings, C) {
    const values = C.matrixFilterValues(true, C.neutralizeMatrix(settings.strength, settings.whitePoint));
    const svg = `<svg xmlns='http://www.w3.org/2000/svg'><filter id='n' color-interpolation-filters='sRGB'><feColorMatrix type='matrix' values='${values}'/></filter></svg>`;
    return [
      ":root{color-scheme:dark !important}",
      `[data-adm-i="1"]:is(#adm-x,*){filter:invert(1) !important}`,
      `[data-adm-i="2"]:is(#adm-x,*){filter:invert(1) hue-rotate(180deg) !important}`,
      `[data-adm-i="3"]:is(#adm-x,*){filter:url("data:image/svg+xml,${encodeURIComponent(svg)}#n") !important}`,
      "",
    ].join("\n");
  }

  function imageMode(image, res, rect) {
    if (!res || res.error) return 0;
    if (res.svg) {
      if (!image.filtered) return 0;
      if (image.forced || image.kind !== "content") return 3;
      if (res.colorful) return 0;
      if (rect && rect.width > 0.4 * innerWidth && rect.height > 0.4 * innerHeight) return 3;
      return res.opaque || image.veto ? 0 : 3;
    }
    if (image.forced) return 2;
    if (image.kind === "content") {
      if (!image.filtered || !rect || rect.width > 260 || rect.height > 260) return 0;
      return res.kind;
    }
    return res.kind;
  }

  // Background images are only inverted for sprites: tile at least twice the box, box empty.
  function spriteRect(el, cs, layer, natural) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || !natural.width || !natural.height) return null;
    const size = layer.size.split(/\s+/);
    let tw = natural.width;
    let th = natural.height;
    if (/px$/.test(size[0])) {
      tw = parseFloat(size[0]);
      th = /px$/.test(size[1] || "") ? parseFloat(size[1]) : (tw * natural.height) / natural.width;
    } else if (size[0] !== "auto") return null;
    if (!(tw >= 2 * box.width || th >= 2 * box.height)) return null;
    if (box.width > 260 || box.height > 260) return null;
    if ((el.textContent || "").trim() || el.querySelector("img,svg,video,canvas")) return null;
    const pos = splitTop(cs.backgroundPosition)[0].split(/\s+/);
    const px = (v) => (/px$/.test(v) ? parseFloat(v) : /^0%?$/.test(v) ? 0 : NaN);
    const x = -px(pos[0] || "0");
    const y = -px(pos[1] || "0");
    if (Number.isNaN(x) || Number.isNaN(y)) return null;
    const sx = natural.width / tw;
    const sy = natural.height / th;
    return { x: Math.round(x * sx), y: Math.round(y * sy), w: Math.round(box.width * sx), h: Math.round(box.height * sy) };
  }

  function replaceBackgroundUrl(bgImage, url, replacement) {
    const parts = splitTop(bgImage);
    let replaced = false;
    const out = parts.map((p) => {
      if (!replaced && /^url\(/.test(p) && p.includes(url.split("/").pop().split("?")[0])) {
        replaced = true;
        return replacement;
      }
      return p;
    });
    return replaced ? out.join(", ") : null;
  }

  root.ADMPolicy = { finishText, computeImageGrids, imageVetoed, imageJob, sweep, finishSwatches, rootContext, makeState, adjustElement, adjustPseudo, baseCss, imageMode, spriteRect, replaceBackgroundUrl, splitTop, layers, fillsBox, domainMatches, quirkSelectors, QUIRKS };
  if (typeof module !== "undefined") module.exports = root.ADMPolicy;
})(typeof globalThis !== "undefined" ? globalThis : this);
