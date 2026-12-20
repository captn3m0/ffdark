(function (root) {
  "use strict";

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  // Port of WebCore::Style::AppleInvertLightness (StyleAppleInvertLightnessFunction.cpp), see NOTICE.
  function hueRotate(c, amount) {
    const [r, g, b, alpha] = c;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const lightness = 0.5 * (max + min);
    let saturation;
    if (!chroma) saturation = 0;
    else if (lightness <= 0.5) saturation = chroma / (max + min);
    else saturation = chroma / (2 - (max + min));
    if (!saturation) return [lightness, lightness, lightness, alpha];

    let hue;
    if (max === r) hue = 60 * ((g - b) / chroma) + 360;
    else if (max === g) hue = 60 * ((b - r) / chroma) + 120;
    else hue = 60 * ((r - g) / chroma) + 240;
    if (hue >= 360) hue -= 360;
    hue /= 360;
    hue = (hue + amount) % 1;

    const temp2 = lightness <= 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
    const temp1 = 2 * lightness - temp2;
    hue *= 6;
    const calc = (t1, t2, h) => {
      if (h < 0) h += 6;
      else if (h >= 6) h -= 6;
      if (h < 1) return t1 + (t2 - t1) * h;
      if (h < 3) return t2;
      if (h < 4) return t1 + (t2 - t1) * (4 - h);
      return t1;
    };
    return [calc(temp1, temp2, hue + 2), calc(temp1, temp2, hue), calc(temp1, temp2, hue - 2), alpha];
  }

  const TO_DARK = [
    [-0.770, 0.059, -0.089, 0.0, 1.0],
    [0.030, -0.741, -0.089, 0.0, 1.0],
    [0.030, 0.059, -0.890, 0.0, 1.0],
  ];
  const TO_LIGHT = [
    [-1.300, -0.097, 0.147, 0.0, 1.25],
    [-0.049, -1.347, 0.146, 0.0, 1.25],
    [-0.049, -0.097, -1.104, 0.0, 1.25],
  ];

  function applyMatrix(m, c) {
    const out = m.map((row) => row[0] * c[0] + row[1] * c[1] + row[2] * c[2] + row[3] * c[3] + row[4]);
    return [out[0], out[1], out[2], c[3]];
  }

  function invertLightness(c) {
    return applyMatrix(TO_DARK, hueRotate(c, 0.5)).map(clamp01);
  }

  function inverseInvertLightness(c) {
    return hueRotate(applyMatrix(TO_LIGHT, c), 0.5).map(clamp01);
  }

  const DEFAULTS = { strength: 0.88, whitePoint: 0.12, luminanceThreshold: 0.375 };

  function neutralizeMatrix(a = DEFAULTS.strength, b = DEFAULTS.whitePoint) {
    const base = [0.03, 0.059, -0.089];
    return [0, 1, 2].map((r) => [...base.map((v, j) => (j === r ? v - a : v)), 0, a + b]);
  }

  const cache = new Map();
  let current = null;
  function neutralize(c, a = DEFAULTS.strength, b = DEFAULTS.whitePoint) {
    if (!current || current.a !== a || current.b !== b) {
      const key = `${a},${b}`;
      current = cache.get(key);
      if (!current) cache.set(key, (current = { a, b, m: neutralizeMatrix(a, b), memo: new WeakMap() }));
    }
    if (!Object.isFrozen(c)) return applyMatrix(current.m, hueRotate(c.map((v) => (Number.isNaN(v) ? 0 : v)), 0.5)).map(clamp01);
    let out = current.memo.get(c);
    if (!out) current.memo.set(c, (out = Object.freeze(applyMatrix(current.m, hueRotate(c.map((v) => (Number.isNaN(v) ? 0 : v)), 0.5)).map(clamp01))));
    return out;
  }

  const COLOR_SRC = "(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\([^()]*\\)|#[0-9a-fA-F]{3,8}\\b";
  const gam = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  const signed = (f) => (v) => (v < 0 ? -f(-v) : f(v));
  const toGamma = signed(gam);
  const toLin = signed((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  const mul = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
  const XYZ65_TO_LRGB = [[3.2409699419, -1.5373831776, -0.4986107603], [-0.9692436363, 1.8759675015, 0.0415550574], [0.0556300797, -0.2039769589, 1.0569715142]];
  const D50_TO_D65 = [[0.9554734528, -0.0230985368, 0.0632593086], [-0.0283697093, 1.0099954580, 0.0210413988], [0.0123014865, -0.0205076964, 1.3303659366]];
  const P3_TO_XYZ65 = [[0.4865709486, 0.2656676932, 0.1982172852], [0.2289745641, 0.6917385218, 0.0792869141], [0, 0.0451133819, 1.0439443689]];

  function hueOf(tok) {
    const v = parseFloat(tok);
    if (/rad$/.test(tok)) return (v * 180) / Math.PI;
    if (/grad$/.test(tok)) return v * 0.9;
    if (/turn$/.test(tok)) return v * 360;
    return v;
  }

  function labToLrgb(L, a, b) {
    const fy = (L + 16) / 116;
    const fx = fy + a / 500;
    const fz = fy - b / 200;
    const inv = (t) => (t * t * t > 216 / 24389 ? t * t * t : (116 * t - 16) / (24389 / 27));
    const xyz50 = [inv(fx) * 0.3457 / 0.3585, L > 8 ? Math.pow(fy, 3) : L / (24389 / 27), inv(fz) * (1 - 0.3457 - 0.3585) / 0.3585];
    return mul(XYZ65_TO_LRGB, mul(D50_TO_D65, xyz50));
  }

  function oklabToLrgb(L, a, b) {
    const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
    const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
    const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  }

  function hslToRgb(h, s, l) {
    h = (((h % 360) + 360) % 360) / 360;
    return fromHsl(h, s, l, 1).slice(0, 3);
  }

  // Firefox keeps lab/lch/oklch in computed values, so every CSS colour space is converted.
  function parseFn(name, body) {
    const [main, alphaTok] = body.split("/").map((x) => x && x.trim());
    let parts = main.split(/[\s,]+/).filter(Boolean);
    let alpha = 1;
    if (alphaTok !== undefined) alpha = /%$/.test(alphaTok) ? parseFloat(alphaTok) / 100 : alphaTok === "none" ? 0 : parseFloat(alphaTok);
    else if (/^(rgba?|hsla?)$/.test(name) && parts.length === 4) alpha = /%$/.test(parts[3]) ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    let space = null;
    if (name === "color") (space = parts[0]), (parts = parts.slice(1));
    const num = (t, pct = 1) => (t === "none" || t === undefined ? 0 : /%$/.test(t) ? (parseFloat(t) / 100) * pct : parseFloat(t));
    let rgb;
    let linear = false;
    switch (name) {
      case "rgb":
      case "rgba":
        rgb = parts.slice(0, 3).map((t) => num(t, 255) / 255);
        break;
      case "hsl":
      case "hsla":
        rgb = hslToRgb(hueOf(parts[0]), num(parts[1], 100) / 100, num(parts[2], 100) / 100);
        break;
      case "hwb": {
        let w = num(parts[1], 100) / 100;
        let bl = num(parts[2], 100) / 100;
        if (w + bl >= 1) (w /= w + bl), (bl = 1 - w);
        rgb = hslToRgb(hueOf(parts[0]), 1, 0.5).map((v) => v * (1 - w - bl) + w);
        break;
      }
      case "lab":
        (rgb = labToLrgb(num(parts[0], 100), num(parts[1], 125), num(parts[2], 125))), (linear = true);
        break;
      case "lch": {
        const L = num(parts[0], 100);
        const Cc = num(parts[1], 150);
        const H = (hueOf(parts[2] || "0") * Math.PI) / 180;
        (rgb = labToLrgb(L, Cc * Math.cos(H), Cc * Math.sin(H))), (linear = true);
        break;
      }
      case "oklab":
        (rgb = oklabToLrgb(num(parts[0], 1), num(parts[1], 0.4), num(parts[2], 0.4))), (linear = true);
        break;
      case "oklch": {
        const L = num(parts[0], 1);
        const Cc = num(parts[1], 0.4);
        const H = (hueOf(parts[2] || "0") * Math.PI) / 180;
        (rgb = oklabToLrgb(L, Cc * Math.cos(H), Cc * Math.sin(H))), (linear = true);
        break;
      }
      case "color": {
        const v = parts.slice(0, 3).map((t) => num(t, 1));
        if (space === "srgb") rgb = v;
        else if (space === "srgb-linear") (rgb = v), (linear = true);
        else if (space === "display-p3") (rgb = mul(XYZ65_TO_LRGB, mul(P3_TO_XYZ65, v.map(toLin)))), (linear = true);
        else if (space === "xyz" || space === "xyz-d65") (rgb = mul(XYZ65_TO_LRGB, v)), (linear = true);
        else if (space === "xyz-d50") (rgb = mul(XYZ65_TO_LRGB, mul(D50_TO_D65, v))), (linear = true);
        else return null;
        break;
      }
      default:
        return null;
    }
    if (rgb.some((v) => Number.isNaN(v)) || Number.isNaN(alpha)) return null;
    if (linear) rgb = rgb.map(toGamma);
    return [...rgb.map(clamp01), clamp01(alpha)];
  }

  // Computed styles repeat a handful of colour strings, so parsed results are shared (and frozen).
  const parsed = new Map();
  function parse(str) {
    if (!str) return null;
    let c = parsed.get(str);
    if (c === undefined) {
      if (parsed.size >= 4096) parsed.clear();
      c = parseText(str);
      parsed.set(str, c && Object.freeze(c));
    }
    return c;
  }

  function parseText(str) {
    const s = String(str).trim().toLowerCase();
    if (s === "transparent") return [0, 0, 0, 0];
    const m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = h.replace(/./g, "$&$&");
      if (h.length !== 6 && h.length !== 8) return null;
      const n = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
      return [n(0), n(2), n(4), h.length === 8 ? n(6) : 1];
    }
    const f = s.match(/^([a-z]+)\((.*)\)$/);
    return f ? parseFn(f[1], f[2]) : null;
  }

  const formatted = new WeakMap();
  function format(c) {
    if (!Object.isFrozen(c)) return formatText(c);
    let text = formatted.get(c);
    if (text === undefined) formatted.set(c, (text = formatText(c)));
    return text;
  }

  function formatText(c) {
    const b = (v) => Math.round(clamp01(v) * 255);
    const a = Math.round(clamp01(c[3]) * 1000) / 1000;
    return a >= 1 ? `rgb(${b(c[0])}, ${b(c[1])}, ${b(c[2])})` : `rgba(${b(c[0])}, ${b(c[1])}, ${b(c[2])}, ${a})`;
  }

  const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const luminance = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);

  function over(top, bottom) {
    const a = top[3] + bottom[3] * (1 - top[3]);
    if (!a) return [0, 0, 0, 0];
    const ch = (i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a;
    return [ch(0), ch(1), ch(2), a];
  }

  function contrast(fg, bg) {
    const solidBg = bg[3] < 1 ? over(bg, [1, 1, 1, 1]) : bg;
    const solidFg = fg[3] < 1 ? over(fg, solidBg) : fg;
    const l1 = luminance(solidFg);
    const l2 = luminance(solidBg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function toHsl(c) {
    const [r, g, b] = c;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (!d) return [0, 0, l];
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  function fromHsl(h, s, l, a) {
    if (!s) return [l, l, l, a];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const f = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [f(h + 1 / 3), f(h), f(h - 1 / 3), a];
  }

  function ensureContrast(fg, bg, target) {
    if (contrast(fg, bg) >= target) return fg;
    const [h, s, l] = toHsl(fg);
    const solidBg = bg[3] < 1 ? over(bg, [1, 1, 1, 1]) : bg;
    const goLight = luminance(solidBg) < 0.18;
    const end = goLight ? 1 : 0;
    const opaque = (c) => [c[0], c[1], c[2], Math.max(fg[3], 0.87)];
    if (contrast(opaque(fromHsl(h, s, end, 1)), bg) < target) return opaque(fromHsl(h, s, end, 1));
    let lo = l;
    let hi = end;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (contrast(opaque(fromHsl(h, s, mid, 1)), bg) >= target) hi = mid;
      else lo = mid;
    }
    return opaque(fromHsl(h, s, hi, 1));
  }

  const q8 = (c) => [Math.round(clamp01(c[0]) * 255) / 255, Math.round(clamp01(c[1]) * 255) / 255, Math.round(clamp01(c[2]) * 255) / 255, c[3]];
  const ratioY = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const yText = (bg, fg) => luminance(fg[3] >= 1 ? fg : over(fg, bg));

  // Port of textColorCorrectedForAutomaticDarkMode: WCAG 4.5:1, 8-step lightness bisection.
  function correctTextColor(paint, authored, bd) {
    if (!bd) return paint;
    if (bd.c1) {
      const r = ratioY(yText(bd.c1, authored), luminance(bd.c1));
      if (r < 1.5) return paint;
      if (bd.flag0 && r >= 4.5) return authored;
    } else if (bd.flag0) {
      if (!bd.c0) return authored;
      if (ratioY(yText(bd.c0, authored), luminance(bd.c0)) >= 4.5) return authored;
    }
    if (!bd.c0) return paint;
    const lb = luminance(bd.c0);
    const lt = yText(bd.c0, paint);
    if (ratioY(lt, lb) >= 4.5) return paint;
    const safe = paint.map((v) => (Number.isNaN(v) ? 0 : v));
    const [h, s, l0] = toHsl(safe);
    const at = (l) => q8(fromHsl(h, s, l, safe[3]));
    let up = lt >= lb;
    if (ratioY(yText(bd.c0, at(up ? 1 : 0)), lb) < 3) {
      const cW = lb > 1 ? (lb + 0.05) / 1.05 : 1.05 / (lb + 0.05);
      const cB = lb > 0 ? (lb + 0.05) / 0.05 : 0.05 / (lb + 0.05);
      up = cW >= cB;
    }
    let best = at(up ? 1 : 0);
    if (ratioY(yText(bd.c0, best), lb) < 4.5) return paint;
    let lo = up ? l0 : 0;
    let hi = up ? 1 : l0;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2;
      const c = at(mid);
      const ok = ratioY(yText(bd.c0, c), lb) >= 4.5;
      if (ok) best = c;
      if (ok === up) hi = mid;
      else lo = mid;
    }
    return best;
  }

  function oklchChroma(c) {
    const [r, g, b] = [lin(c[0]), lin(c[1]), lin(c[2])];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return Math.hypot(A, B);
  }

  function mapColors(value, fn) {
    return value.replace(new RegExp(COLOR_SRC, "g"), (tok) => {
      const c = parse(tok);
      return c ? format(fn(c)) : tok;
    });
  }

  function matrixFilterValues(withHueRotate, m = neutralizeMatrix()) {
    const H = [
      [-0.574, 1.43, 0.144],
      [0.426, 0.43, 0.144],
      [0.426, 1.43, -0.856],
    ];
    const rows = m.map((row) => {
      const lin3 = [0, 1, 2].map((j) => (withHueRotate ? row[0] * H[0][j] + row[1] * H[1][j] + row[2] * H[2][j] : row[j]));
      return [...lin3, 0, row[4]];
    });
    rows.push([0, 0, 0, 1, 0]);
    return rows.map((r) => r.map((v) => +v.toFixed(4)).join(" ")).join(" ");
  }

  root.ADMColor = {
    hueRotate,
    invertLightness,
    inverseInvertLightness,
    neutralize,
    neutralizeMatrix,
    applyMatrix,
    DEFAULTS,
    parse,
    format,
    luminance,
    over,
    contrast,
    toHsl,
    fromHsl,
    ensureContrast,
    correctTextColor,
    oklchChroma,
    COLOR_SRC,
    mapColors,
    q8,
    matrixFilterValues,
    TO_DARK,
  };
  if (typeof module !== "undefined") module.exports = root.ADMColor;
})(typeof globalThis !== "undefined" ? globalThis : this);
