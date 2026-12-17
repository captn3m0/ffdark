# ffdark plan: closing the remaining approximations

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
  was not injected into `file://` pages either, so this is Firefox's behaviour, not ffdark's.
- `getComputedStyle` privacy: documented, not shipped. Returning authored values needs the
  override sheets switched off around each read, measured at ~14 ms per read on a 4,000-element page.

## Verification

- `node --test test/`, plus every fixture over HTTP in headless Firefox (Marionette driver in
  `re-notes/tools/`, kept out of git).
- wpt.fyi pixel comparison against the WebKit blog screenshot.
- FOUT frame test with a delayed stylesheet, and the per-site-disable variant.
- Perf page (4,000 elements, a 16 ms animation).
