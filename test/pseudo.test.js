"use strict";
const test = require("node:test");
const assert = require("node:assert");
const Q = require("../src/pseudo.js");

test("subject keeps the selector an element must match to own the pseudo-element", () => {
  assert.deepStrictEqual(Q.subject(".nav > li.active a:hover::after"), { selector: ".nav > li.active a:hover", key: null, exact: true });
  assert.deepStrictEqual(Q.subject(".clearfix::after"), { selector: ".clearfix", key: ".clearfix", exact: true });
  assert.deepStrictEqual(Q.subject("#main.x::before"), { selector: "#main.x", key: "#main", exact: true });
  assert.deepStrictEqual(Q.subject("li:not(.a)[x=y]::before"), { selector: "li:not(.a)[x=y]", key: null, exact: true });
});

test("a universal or scoped subject is never narrowed wrongly", () => {
  assert.equal(Q.subject("::before").selector, "*");
  assert.equal(Q.subject("a ::after").selector, "a *");
  assert.equal(Q.subject(":scope > a::before").exact, false);
  assert.equal(Q.subject('[title="a b"] i.x::before').key, null);
});

test("selector lists split on top-level commas only", () => {
  assert.deepStrictEqual(Q.splitList("a, b:is(c, d), [x='1,2']"), ["a", "b:is(c, d)", "[x='1,2']"]);
});
