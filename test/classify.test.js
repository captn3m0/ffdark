"use strict";
const test = require("node:test");
const assert = require("node:assert");
require("../src/color.js");
const K = require("../src/classify.js");

function image(w, h, fn) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(fn(x, y), 4 * (y * w + x));
  return d;
}
const inBars = (x, y) => y > 10 && y < 40 && x % 20 < 8;

test("black glyphs on white are SimpleInvert", () => {
  const d = image(120, 50, (x, y) => (inBars(x, y) ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  assert.equal(K.classifyPixels(d, 120, 50), K.SIMPLE_INVERT);
});

test("black glyphs on transparent are SimpleInvert", () => {
  const d = image(120, 50, (x, y) => (inBars(x, y) ? [0, 0, 0, 255] : [0, 0, 0, 0]));
  assert.equal(K.classifyPixels(d, 120, 50), K.SIMPLE_INVERT);
});

test("white glyphs on black stay unchanged", () => {
  const d = image(120, 50, (x, y) => (inBars(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  assert.equal(K.classifyPixels(d, 120, 50), K.UNCHANGED);
});

test("flat single-hue logo on white is ColorPreservingInvert", () => {
  const d = image(120, 50, (x, y) => (inBars(x, y) ? [20, 60, 160, 255] : [255, 255, 255, 255]));
  assert.equal(K.classifyPixels(d, 120, 50), K.COLOR_PRESERVING_INVERT);
});

test("noise and gradients stay unchanged", () => {
  let s = 7;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 255;
  const noise = image(80, 80, () => [rnd(), rnd(), rnd(), 255]);
  assert.equal(K.classifyPixels(noise, 80, 80), K.UNCHANGED);
  const grad = image(100, 100, (x, y) => [x * 2.5, y * 2.5, 128, 255]);
  assert.equal(K.classifyPixels(grad, 100, 100), K.UNCHANGED);
});

test("matrices match CSS invert and invert+hue-rotate", () => {
  const px = new Uint8ClampedArray([255, 255, 255, 255, 0, 102, 204, 255]);
  K.applyColorMatrix(px, K.matrixFor(K.SIMPLE_INVERT));
  assert.deepStrictEqual([...px.slice(0, 3)], [0, 0, 0]);
  const p2 = new Uint8ClampedArray([255, 255, 255, 255]);
  K.applyColorMatrix(p2, K.matrixFor(K.COLOR_PRESERVING_INVERT));
  assert.deepStrictEqual([...p2.slice(0, 3)], [0, 0, 0]);
});

// Outcomes of the classifier as first ported, for a fixed synthetic corpus: later rewrites must not change a decision.
const GOLDEN = "000000000000010200000000200000000222000000010000000001000000000000000000000000000000020000000022000000002200000002200000" +
  "000100000000000200000000200000000020200000002000000001000000000000000000010000000000000000000002000000010000000000000000" +
  "000000000000002000000000000000000000000000000200000000200000000220000000000000000000000000000000000000000200000000000000" +
  "000022000000010000000000000000000102000000000000000000200000000122000000000000000001220000000020000000000000000000200000";

test("classifier decisions match the reference outcomes", () => {
  const { corpus } = require("./helpers/corpus.js");
  const got = corpus(GOLDEN.length).map((im) => K.classifyPixels(im.data, im.w, im.h)).join("");
  assert.equal(got, GOLDEN);
});
