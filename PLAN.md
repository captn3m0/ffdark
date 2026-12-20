# ffdarkly plan: closing the remaining approximations

Status of the follow-up work after the initial port. Each item lists what was measured and what changed.

## 0. History fix: done

- The first commit's author was rewritten to `commits@captnemo.in`, keeping author dates.
- The tree was verified identical before and after, then pushed with `--force-with-lease`.

## 1. Image grids: done (exact rules)

- Decoded from WebCore (`re-notes/findings-grids.md`). The old port's assumptions were wrong:
  - The sort key is the card's rounded border-box size, not a position.
  - The compared fields are the image's painted size after `object-fit`.
  - The grid parent is the nearest of 16 ancestors that holds the most same-size cards.
- A group is published when the image sizes differ by more than 2px, no card is light, or the parent is a horizontal scroller.
- Light cards keep their colours; other filtered cards are pinned to the colour above the group.
- Path B (lone known-opaque photo) is exact too:
  - only the two adjacent element siblings are checked
  - the container climbs bare div/a/span wrappers
  - the container's area must be under 3× the image's
  - the container must differ from the image size by more than 2px
- Fixture `grid.html`: a uniform grid (not published, goes dark), a mixed-aspect grid (published,
  stays white) and a lone JPEG (wrapper pinned to the page colour above it).
- Still assumed: page zoom of 1, and document order where Safari iterates a hash set.

## 2. "Known opaque" photos: kept, with a better signal

- Measured: a content-script `fetch` of an image the page already loaded is *not* served from the
  page's cache (the image server saw a second request). Reading PNG/WebP headers would refetch.
- Change: JPEG is recognised by URL or by the page's Resource Timing `contentType`, at no network cost.

## 3. Paint order for backdrops: done

- `stackingInfo` records each element's stacking context and paint layer: negative z, block,
  float, inline, positioned or z 0, positive z.
- `paintsBefore` compares two elements in CSS painting order, and the 4-corner vote picks the
  topmost box painted at or before the text.
- Text correction now runs after the whole pass, as Safari's backdrop pass does, so a backdrop
  later in the DOM (for example `z-index: -1`) is found.
- Fixture `zorder.html`: the old build left the text at about 1.4:1; the new build reaches 4.5:1.
- Raised-surface levels stay in tree order: the recovered rule walks boxes in pre-order.
- Cost: the 4,000-element page's full pass went from 533 ms to 609 ms in a headless VM.

## 4. SVG `<img>`: done

- Firefox honours `content: url()` and `image-set()` on `<img>` (verified by pixel sampling).
- SVG images are rasterised at displayed size × device pixel ratio, neutralized per pixel, and
  swapped in with `content: image-set(...)`. The layout box is unchanged.
- The CSS filter remains only as a fallback when the raster cannot be built.

## 5. Smaller gaps

- Pseudo-element text: done. Quoted `::before`/`::after` content is contrast-corrected against its
  own background or the element's backdrop.
- `file://` pages: documented. A minimal extension with `<all_urls>` and `file:///*` permissions
  was not injected into `file://` pages either, so this is Firefox's behaviour, not ffdarkly's.
- `getComputedStyle` privacy: documented, not shipped. Returning authored values needs the
  override sheets switched off around each read, measured at ~14 ms per read on a 4,000-element page.

## 6. Performance: done

Profiled with the Gecko profiler in headless Firefox 162 (harness in `re-notes/tools/perf/`, kept out of git).

- **Quadratic dirty-root filter.** `roots.some((o) => o.contains(n))` over every parser-added node was 73 s of an
  83 s load on a 20,000-element page. It is now an ancestor walk against the dirty set.
- **One selector bucket.** Every `[data-adm="N"]` rule sat in the same attribute bucket, so each element tested every
  rule and the page's own restyles slowed with the sheet. The block id is now part of the attribute name.
- **Repeated full passes.** A static page got three, and every new `<style>` or body class change another. Now the
  first pass over the whole body is the complete one, a new sheet redoes only what its selectors match (or its
  shadow host), and passes are budgeted: about half the main thread while parsing, a tenth afterwards.
- **Two whole-document restyles per small change**, ten times a second on any page with a script animation. Inline
  style changes are compared by meaning; pure moves and fades wait until the animation is quiet.
- **Transitions corrupted the reads** (found on the way, not a speed issue). Switching the sheet started the page's
  own colour transitions, so passes read half-way colours and elements flipped back to light. Transitions now have
  zero duration around the switch, and the switch is undone in a microtask so one task pays for one restyle.
- **Per element.** Each computed-style property is read once through named accessors, `::before`/`::after` are read
  only where a rule with `content` matches (with a sampled audit), paint-order comparisons and colours are memoised.
- **Images.** The classifier computes each statistic on demand (same decisions, golden test), pixel work runs in
  slices, a loaded image no longer causes an element pass, and the grid opacity probe is cached per image.

Busy main-thread time in ms, profiler on (i7-8550U):

| Scenario | No extension | Before | After |
|---|---|---|---|
| Load, 5,000 elements | 256 | 2,200 | 764 |
| Load, 20,000 elements | 569 | 83,391 | 2,538 |
| Load, `perf.html` (4,000 flat rows) | 1,276 | 7,806 | 1,868 |
| Load, 5,000 elements + 240 thumbnails | 610 | 6,189 | 3,136 |
| 8 s, body class toggled every 0.5 s | 432 | 7,538 | 1,129 |
| 8 s, a new `<style>` every 0.3 s | 545 | 7,440 | 730 |
| 8 s, one card's class every 50 ms | 742 | 3,205 | 1,009 |
| 8 s, typing into an editable box | 1,214 | 2,729 | 1,806 |

- Frames painted in 6 s by a page that restyles 6,000 elements every 100 ms, with 30 / 1,000 / 4,000 rules in the
  sheet: 313 / 170 / 21 before, 332 / 278 / 284 after (no extension: about 300).
- Wikipedia's "Firefox" article (13,989 elements): 17 passes, 10 of them full, 32 s in passes before; two or three
  full passes of about 1 s each after.
- Unchanged output was checked element by element (every computed colour) on all fixtures, a 20,000-element page,
  dynamic pages and two live sites. The only differences are where the old build mis-read transitions, and the
  per-session canvas noise in replaced images.
- Still open: a complete pass is one task of about 40 µs per element (80 µs under heavy CSS).

## Verification

- `node --test test/`, plus every fixture over HTTP in headless Firefox (Marionette driver in
  `re-notes/tools/`, kept out of git).
- wpt.fyi pixel comparison against the WebKit blog screenshot.
- FOUT frame test with a delayed stylesheet, and the per-site-disable variant.
- Perf page (4,000 elements, a 16 ms animation).
