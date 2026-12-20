# ffdarkly

A Firefox port of Safari's [Adaptive Dark Mode](https://webkit.org/blog/18541/introducing-adaptive-dark-mode/)
(Safari 27.3 beta). Light pages are adapted to dark. Pages that already support dark mode, or opt out
with `color-scheme: light only`, are left alone.

## Where the algorithm comes from

The open-source WebKit tree contains only the plumbing (`ENABLE(ADAPTIVE_DARK_MODE)` hooks). The
algorithms live in Apple's private `WebKitAdditions`:
[StyleAppleColorFilter.h#L39-L45](https://github.com/WebKit/WebKit/blob/508f74f133bec7ada281278da25406f963dbd6bd/Source/WebCore/style/values/filter-effects/StyleAppleColorFilter.h#L39-L45),
[NativeImageCG.cpp#L50-L51](https://github.com/WebKit/WebKit/blob/508f74f133bec7ada281278da25406f963dbd6bd/Source/WebCore/platform/graphics/cg/NativeImageCG.cpp#L50-L51),
[GraphicsContextCG.cpp#L414-L420](https://github.com/WebKit/WebKit/blob/508f74f133bec7ada281278da25406f963dbd6bd/Source/WebCore/platform/graphics/cg/GraphicsContextCG.cpp#L414-L420).

The behaviour was recovered for interoperability from the shipped `WebCore.framework` in
Safari Technology Preview for macOS 27 (built 2026-12-10). That build keeps local symbols for
`AXCustomColorModeController`, `ImageInversionClassifier` and `PageAppearanceEstimator`.
Only parameters and decision logic were taken; the code here is written from scratch. See `NOTICE`.

| Piece | Source |
|---|---|
| Hue-preserving lightness inversion (HSL hue-rotate 180°, then a 3×5 matrix) | public WebKit (`AppleInvertLightness`), ported verbatim |
| Matrix family `[0.03, 0.059, -0.089] − a·e_r`, offset `a + b` | binary (`computeNeutralizeFilter`) |
| `a` = InvertStrength 0.88, `b` = WhitePoint 0.12, dark threshold 0.375 | binary (`Settings` constructor defaults) |
| Page detection: authored themes, style score, area estimate | binary (`PageAppearanceEstimator`) |
| Text contrast: WCAG 4.5:1, 8-step lightness bisection, 4-corner backdrop vote | binary (`textColorCorrectedForAutomaticDarkMode`) |
| Per-element filter placement, raised surfaces, 21 site quirks | binary (`adjustStyleInternal`, `axCustomColorModeElementQuirks`) |
| Dark controls, swatches, difference overlays, image veto, image grids | binary (`adjustAfterLayout`, `updateImageBackdrop`, `updateImageGrids`) |
| Image classifier and inversion matrices | binary (`ImageInversionClassifier::classify`) |
| Dark shadows kept as depth cues, raised-surface hairlines | binary (`isDepthCueColor`, `strokeSurfaceHairline`) |

With the defaults a gray `v` maps to `0.88·(1 − v) + 0.12`. White becomes `#1f1f1f`, black becomes
white, and saturated colours keep their hue.

## How it works

### 1. Should this page be adapted?

Like Safari, the page is adapted unless detection says otherwise: an *unknown* verdict means *on*.
Detection runs twice, then the verdict is frozen until the next navigation.

```mermaid
flowchart TD
    A[Page loads] --> B{Extension enabled,<br/>site not disabled,<br/>system dark or mode = always?}
    B -- no --> OFF[Leave page untouched]
    B -- yes --> C{Authored dark theme?<br/>color-scheme is dark,<br/>or includes dark on a dark system}
    C -- yes --> OFF
    C -- no --> D{color-scheme: light only?<br/>CSS on root/body or meta tag}
    D -- yes --> OFF
    D -- no --> E[Stage 0 at DOMContentLoaded:<br/>style score]
    E --> E1["root background dark? (weight 4)<br/>share of light text characters (weight 2)<br/>share of dark element backgrounds (weight 1)"]
    E1 --> F{score > 0.6?}
    F -- dark --> OFF
    F -- light or unsure --> G[Stage 1 after next layout:<br/>area estimate over up to 3 viewports]
    G --> G1["topmost boxes first, images and media occlude,<br/>root colour fills the rest,<br/>luminance under 0.375 is dark, over 0.5 is light"]
    G1 --> H{dark share > 0.6?}
    H -- yes --> OFF
    H -- no --> ON[Adapt the page]
```

### 2. What happens to each element

Safari places its colour filter on the root element and lets it inherit. Each element can drop it
for its subtree, or put it back. Every element is processed from its authored computed style
(the overrides are switched off while reading, with transitions frozen so nothing animates). The
results become rules in an extension-owned stylesheet per document and shadow root. Each rule has
its own `data-adm-N` attribute name, so the style system looks a rule up instead of testing them all.

```mermaid
flowchart TD
    S[Element + authored computed style] --> Q{color-scheme dark or light only, preserve quirk,<br/>canvas, video, mask, multi-colour swatch group?}
    Q -- yes --> OFF[Filter off for the subtree:<br/>authored colours]
    Q -- no --> BG{Own background}
    BG -- "dark: luminance under 0.375, alpha 0.5+" --> OFF
    BG -- "dark control that would lose contrast" --> ON
    BG -- "full-screen difference overlay" --> TR[Background made transparent]
    BG -- "raster image filling the box" --> OFF
    BG -- "dark gradient" --> OFF
    BG -- "light, alpha 0.85+" --> ON[Filter on for the subtree]
    BG -- "none or translucent" --> INH[Inherit parent's state]
    ON --> SV{Inline SVG with more than<br/>3 hues, or a large opaque backdrop?}
    INH --> SV
    SV -- yes --> OFF
    SV -- no --> M[Neutralize colours: background, borders,<br/>outline, gradients, SVG paints, text]
    M --> SH[Dark box-shadows stay dark as depth cues]
    M --> RS[Raised surfaces: white point 0.18 or 0.24<br/>plus a 1px hairline at 23.5% lightness]
    M --> T{Text over a recorded<br/>non-root backdrop?}
    T -- yes --> T2[Keep it if authored contrast is under 1.5:1,<br/>else bisect lightness to reach 4.5:1]
    M --> I{Image}
    I -- "img up to 260x260 px, not on an authored surface" --> CL[Classifier]
    I -- "sprite: tile 2x the box, empty box" --> CL
    I -- "SVG under 0.4 viewport, 3 hues or fewer" --> NZ[Neutralize the SVG's colours]
    CL --> R["SimpleInvert: invert(1)<br/>ColorPreservingInvert: invert(1) hue-rotate(180deg)<br/>Unchanged: leave"]
```

### 3. Images and first paint

Images are never downloaded twice. The content script reads pixels from images the page already
loaded; Firefox lets content scripts read back cross-origin pixels. Background images go through
`new Image()`, which the page's cache serves. The background script makes no network requests.
The image is scaled to fit 300 px, flattened onto white, and measured:

- the share of gray, dark, light and transparent pixels
- flat regions and peaks in the histograms
- a palette of up to 8 colours
- hue coherence and per-channel entropy

Gray line art on a light or transparent background becomes `SimpleInvert`. Flat logos with one hue,
or six colours or fewer, become `ColorPreservingInvert`. Photos and gradients stay `Unchanged`.

To avoid a flash of the light page, settings reach the content script synchronously at
`document_start` through a registered snippet. Passes wait while `<head>` stylesheets are still
loading; rendering is blocked then anyway.

```mermaid
sequenceDiagram
    participant B as Background script
    participant P as Content script
    participant D as Page DOM
    B->>P: settings snippet at document_start
    P->>D: insert override sheet, observe mutations
    D-->>P: head stylesheets loaded
    P->>D: element pass (authored styles read, rules written)
    P->>P: stage 0 and stage 1 page detection
    P->>D: read pixels of loaded images (no refetch)
    P->>P: classifyPixels, then CSS filter or transformed PNG
    D-->>P: mutations, new shadow roots
    P->>D: re-process changed subtrees
```

## Compared with Safari on wpt.fyi

The blog post shows
[wpt.fyi/interop-2026 in Safari](https://webkit.org/wp-content/uploads/Interop-dashboard-with-Adaptive-Dark-Mode_dark-scaled.png).
The same page with this extension in headless Firefox:

![wpt.fyi Interop 2026 with the extension](docs/wpt-fyi-firefox.png)

| Element | Safari (blog screenshot) | This extension |
|---|---|---|
| Page background | `rgb(30,30,30)` | `rgb(31,31,31)` |
| Table stripes | `rgb(41,41,41)` | `rgb(42,42,42)` |
| Score digits | light green | light green |
| Selected toggle | blue, kept | blue, kept |
| Line chart (multi-hue SVG) | white, kept | white, kept |

The scores differ because the dashboard data is live.

## Install

Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick `manifest.json`. For a permanent
install, sign it through AMO, or use Developer Edition / Nightly with `xpinstall.signatures.required` off.

## Settings (toolbar popup)

On/off globally or per site; run when the system is dark (Safari's behaviour) or always; strength
and white point (Safari: 0.88, 0.12); logo/icon adaptation and text-contrast correction toggles.

## Files

| File | Role |
|---|---|
| `src/color.js` | Colour parsing, neutralize matrix, WCAG contrast, text correction |
| `src/detect.js` | Authored theme checks, stage 0 and stage 1 page estimators |
| `src/policy.js` | Per-element decisions (which colours change, and how) |
| `src/classify.js` | Image classifier and inversion matrices |
| `src/images.js` | Pixel reads from loaded images, sprite and SVG replacements |
| `src/pseudo.js` | Finds the elements whose `::before`/`::after` have content, from the page's stylesheets |
| `src/content.js` | Engine: activation, pass scheduling, stylesheet, shadow roots, observer |
| `src/background.js` | Settings, settings snippet, verdict relay to subframes |
| `popup/` | Toolbar settings UI |

## Tests

Unit tests: `node --test test/`. `test/fixtures/` has the pages for manual checks and a 4,000-element animated page for timing; serve them over HTTP:

```sh
uv run python -m http.server 8000 -d test/fixtures   # then http://localhost:8000/light.html
```

## Differences from Safari

- Safari transforms colours at paint time. Here computed styles are overridden, so `getComputedStyle`
  shows adapted colours; reading authored values costs ~14 ms per read (sheet toggle), so no shim.
- Colour changes that come only from `:hover`/`:focus` rules are not adapted until the DOM changes.
- Passes are budgeted (about a tenth of the main thread once loaded); pure move/fade style changes wait for the animation to settle.
- Pseudo-elements are located through the page's stylesheets; a sampled audit reads every element again if CSS the page
  cannot see (another extension's) adds one.
- Text backdrops follow CSS painting order (stacking contexts, z-index, floats), approximated per element.
- SVG `<img>` and SVG backgrounds are rasterised at display resolution and neutralized per pixel;
  Safari restyles the SVG document itself. The "more than 3 hues" test runs on pixels.
- "Known opaque" photos are JPEGs (URL or Resource Timing type): reading PNG headers would refetch.
- Image grids use the exact recovered rules, assuming page zoom 1 and document order for ties.
- Firefox injected no extension content scripts into `file://` pages in testing, even with `file:///*`.
- Canvas is never touched, as in Safari.

## License

[Unlicense](LICENSE), except the WebKit `AppleInvertLightness` port in `src/color.js` (BSD-2, see `NOTICE`).
