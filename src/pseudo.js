(function (root) {
  "use strict";

  const PSEUDO = /::(before|after)/i;
  const KEYED = /^(?:\*|[a-zA-Z][\w-]*)?((?:[.#][\w-]+)+)(?::[\w-]+)*$/;
  const MAX_LISTED = 300;

  // Reading a pseudo-element's style costs a full style resolution, so only elements matching a ::before/::after rule with content are read.
  function subject(selector) {
    const head = selector.slice(0, selector.search(PSEUDO));
    if (!head || /[\s>+~]$/.test(head)) return { selector: `${head}*`, key: null, exact: !/:scope/.test(head) };
    if (/:scope|["'\\|]/.test(head)) return { selector: head, key: null, exact: !/:scope/.test(head) };
    let depth = 0;
    let start = 0;
    for (let i = head.length - 1; i >= 0; i--) {
      const ch = head[i];
      if (ch === ")" || ch === "]") depth++;
      else if (ch === "(" || ch === "[") depth--;
      else if (!depth && (ch === " " || ch === ">" || ch === "+" || ch === "~")) {
        start = i + 1;
        break;
      }
    }
    let simple = "";
    for (const ch of head.slice(start)) {
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (!depth) simple += ch;
    }
    const m = KEYED.exec(simple);
    return { selector: head, key: m ? (/#[\w-]+/.exec(m[1]) || /\.[\w-]+/.exec(m[1]))[0] : null, exact: true };
  }

  function splitList(text) {
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (ch === "," && !depth) out.push(text.slice(start, i).trim()), (start = i + 1);
    }
    out.push(text.slice(start).trim());
    return out;
  }

  function scan(rules, parent, entry) {
    for (let i = 0, n = rules.length; i < n && entry.ok; i++) {
      const rule = rules[i];
      const own = rule.selectorText;
      if (own === undefined) {
        if (rule.styleSheet !== undefined) {
          if (!rule.styleSheet) entry.ok = entry.settled = false;
          else scan(rule.styleSheet.cssRules, parent, entry);
        } else if (rule.cssRules) scan(rule.cssRules, parent, entry);
        continue;
      }
      const nested = rule.cssRules && rule.cssRules.length;
      if (!nested && !parent && !own.includes("::")) continue;
      const full = !parent ? own : splitList(own).map((s) => (s.includes("&") ? s.replace(/&/g, `:is(${parent})`) : `:is(${parent}) ${s}`)).join(",");
      if (PSEUDO.test(full) && rule.style.getPropertyValue("content")) {
        for (const part of splitList(full)) {
          const which = PSEUDO.exec(part);
          if (!which) continue;
          const found = subject(part);
          if (!found.exact) entry.ok = false;
          entry.found.push({ after: which[1].toLowerCase() === "after", selector: found.selector, key: found.key });
        }
      }
      if (nested) scan(rule.cssRules, full, entry);
    }
  }

  const scanned = new WeakMap();
  let serial = 0;
  let last = null;

  function index(doc) {
    if (doc.compatMode === "BackCompat") return null;
    try {
      const entries = [];
      let stamp = "";
      for (const sheet of [...doc.styleSheets, ...(doc.adoptedStyleSheets || [])]) {
        const count = sheet.cssRules.length;
        let entry = scanned.get(sheet);
        if (!entry || entry.count !== count) {
          entry = { id: ++serial, count, found: [], ok: true, settled: true };
          scan(sheet.cssRules, "", entry);
          if (entry.settled) scanned.set(sheet, entry);
        }
        if (!entry.ok) return null;
        entries.push(entry);
        stamp += `${entry.id}:${count},`;
      }
      if (last && last.stamp === stamp) return last.ix;
      const listed = [["q", "img"], ["q", "img"]];
      const keyed = new Map();
      for (const entry of entries) {
        for (const item of entry.found) {
          const side = item.after ? 1 : 0;
          if (!item.key) listed[side].push(item.selector);
          else (keyed.get(item.key) || keyed.set(item.key, [[], []]).get(item.key))[side].push(item.selector);
        }
      }
      last = { stamp, ix: null };
      if (listed[0].length + listed[1].length > MAX_LISTED) return null;
      const ix = { listed: listed.map((list) => list.join(",")), ids: new Map(), classes: new Map() };
      for (const selector of ix.listed) doc.documentElement.matches(selector);
      for (const [key, sides] of keyed) {
        const lists = sides.map((list) => list.join(","));
        for (const selector of lists) if (selector) doc.documentElement.matches(selector);
        (key[0] === "#" ? ix.ids : ix.classes).set(key.slice(1), lists);
      }
      last.ix = ix;
      return ix;
    } catch (e) {
      return null;
    }
  }

  function collect(ix, roots, doc) {
    const sets = [new Set(), new Set()];
    for (let side = 0; side < 2; side++) {
      const selector = ix.listed[side];
      if (roots.length > 8) for (const el of doc.querySelectorAll(selector)) sets[side].add(el);
      else {
        for (const r of roots) {
          if (r.matches(selector)) sets[side].add(r);
          for (const el of r.querySelectorAll(selector)) sets[side].add(el);
        }
      }
    }
    return sets;
  }

  function keyedSides(el, lists, sides) {
    if (!(sides & 1) && lists[0] && el.matches(lists[0])) sides |= 1;
    if (!(sides & 2) && lists[1] && el.matches(lists[1])) sides |= 2;
    return sides;
  }

  // Bit 1: the element may have ::before content, bit 2: ::after content.
  function may(el, ix, sets) {
    let sides = (sets[0].has(el) ? 1 : 0) | (sets[1].has(el) ? 2 : 0);
    if (sides === 3) return 3;
    let lists = ix.ids.size ? ix.ids.get(el.id) : undefined;
    if (lists !== undefined) sides = keyedSides(el, lists, sides);
    const names = ix.classes.size && sides !== 3 ? el.getAttribute("class") : null;
    if (!names) return sides;
    if (!/[ \t\n\f\r]/.test(names)) return (lists = ix.classes.get(names)) === undefined ? sides : keyedSides(el, lists, sides);
    for (const name of names.split(/[ \t\n\f\r]+/)) if ((lists = ix.classes.get(name)) !== undefined) sides = keyedSides(el, lists, sides);
    return sides;
  }

  root.ADMPseudo = { index, collect, may, subject, splitList };
  if (typeof module !== "undefined") module.exports = root.ADMPseudo;
})(typeof globalThis !== "undefined" ? globalThis : this);
