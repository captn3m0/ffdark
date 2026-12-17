"use strict";
const test = require("node:test");
const assert = require("node:assert");
const C = require("../src/color.js");

const close = (a, b, eps = 1 / 255) => a.every((v, i) => Math.abs(v - b[i]) <= eps);
const hex = (s) => C.parse(s);

test("legacy AppleInvertLightness anchors", () => {
  assert.equal(C.format(C.invertLightness(hex("#ffffff"))), "rgb(51, 51, 51)");
  assert.equal(C.format(C.invertLightness(hex("#000000"))), "rgb(255, 255, 255)");
});

test("legacy matrices are inverses for in-gamut colors", () => {
  for (const s of ["#808080", "#336699", "#cc8844", "#e0e0e0", "#4a7a3a", "#993366"]) {
    const c = hex(s);
    assert.ok(close(C.inverseInvertLightness(C.invertLightness(c)), c, 2 / 255), s);
  }
});

test("Safari neutralize matrix maps gray v to a(1-v)+b", () => {
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    const out = C.neutralize([v, v, v, 1]);
    assert.ok(Math.abs(out[0] - (0.88 * (1 - v) + 0.12)) < 1e-6, String(v));
  }
  assert.equal(C.format(C.neutralize(hex("#ffffff"))), "rgb(31, 31, 31)");
});

test("neutralize keeps hue of saturated colors", () => {
  for (const s of ["#0066cc", "#cc3300", "#228833"]) {
    const [h1] = C.toHsl(hex(s));
    const [h2] = C.toHsl(C.neutralize(hex(s)));
    const d = Math.min(Math.abs(h1 - h2), 1 - Math.abs(h1 - h2));
    assert.ok(d < 0.05, `${s} hue drift ${d}`);
  }
});

test("neutralize preserves alpha and zeroes NaN", () => {
  assert.equal(C.neutralize([1, 1, 1, 0.4])[3], 0.4);
  assert.ok(C.neutralize([NaN, 0, 0, 1]).every((v) => !Number.isNaN(v)));
});

test("ensureContrast reaches the target", () => {
  const bgs = ["#1f1f1f", "#333333", "#ffffff", "#0a84ff", "#777777"].map(hex);
  const fgs = ["#000000", "#444444", "#888888", "#0066cc", "#ffcc00", "#ffffff"].map(hex);
  for (const bg of bgs) {
    for (const fg of fgs) {
      const out = C.ensureContrast(fg, bg, 4.5);
      const best = Math.max(C.contrast([1, 1, 1, 1], bg), C.contrast([0, 0, 0, 1], bg));
      assert.ok(C.contrast(out, bg) >= Math.min(4.5, best) - 0.05, `${C.format(fg)} on ${C.format(bg)}`);
    }
  }
});

test("parse handles computed-style forms", () => {
  assert.deepStrictEqual(C.parse("rgba(0, 0, 0, 0)"), [0, 0, 0, 0]);
  assert.deepStrictEqual(C.parse("rgb(255 0 0 / 50%)"), [1, 0, 0, 0.5]);
  assert.deepStrictEqual(C.parse("transparent"), [0, 0, 0, 0]);
  assert.equal(C.parse("var(--x)"), null);
});

test("correctTextColor follows Safari's rules", () => {
  const dark = hex("#1f1f1f");
  const bd = { c0: dark, c1: hex("#ffffff"), flag0: false };
  const fixed = C.correctTextColor(hex("#555555"), hex("#999999"), bd);
  assert.ok(C.contrast(fixed, dark) >= 4.5);
  const keep = hex("#eeeeee");
  assert.deepStrictEqual(C.correctTextColor(keep, hex("#111111"), bd), keep);
  const faint = hex("#2a2a2a");
  assert.deepStrictEqual(C.correctTextColor(faint, hex("#f8f8f8"), bd), faint);
  const img = { c0: null, c1: null, flag0: true };
  assert.deepStrictEqual(C.correctTextColor(hex("#aaaaaa"), hex("#ffffff"), img), hex("#ffffff"));
  assert.deepStrictEqual(C.correctTextColor(keep, keep, null), keep);
});

test("parse handles modern color spaces Firefox keeps in computed style", () => {
  const near = (s, rgb) => assert.ok(C.parse(s).slice(0, 3).every((v, i) => Math.abs(v * 255 - rgb[i]) <= 2), s);
  near("oklch(0.628 0.2577 29.23)", [255, 0, 0]);
  near("lab(100 0 0)", [255, 255, 255]);
  near("lch(0 0 0)", [0, 0, 0]);
  near("hsl(210 100% 40%)", [0, 102, 204]);
  near("color(display-p3 1 1 1)", [255, 255, 255]);
  assert.equal(C.parse("oklab(0.5 0.1 -0.1 / 0.5)")[3], 0.5);
  assert.equal(C.mapColors("lch(50 0 0) 1px 1px", () => [1, 1, 1, 1]), "rgb(255, 255, 255) 1px 1px");
});
