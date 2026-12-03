# base64EncodeCompressConvert

A Chrome extension built to streamline **CSS icon generation, extraction, and optimization** from any webpage—alongside hover/active state capture, Base64 encoding, WebP/PNG conversion, resizing, and local persistence for any image format.

---

## Why This Exists

Modern websites scatter UI icons across inline `<svg>` elements, external `<use>` sprite sheets, CSS `mask-image` layers, pseudo-elements (`::before` / `::after`), icon fonts, and Unicode emoji—often with distinct `:hover` or interactive states. Extracting them cleanly for reuse in CSS (`background-image` or `mask-image`) usually means digging through DevTools, manually resolving inherited colors, stripping editor bloat, and running external optimizers.

**base64EncodeCompressConvert** turns that entire workflow into a single right-click—extracting icons with their live rendered styles (and hover states) intact and automatically choosing the smallest possible Data URI representation.

---

## Core Focus: Icon, SVG, Symbol & Emoji Extraction

Right-click nearly any visual element on a webpage (including inside Shadow DOM and iframes) and select **base64EncodeCompressConvert**:

### 1. Inline `<svg>` & External Sprite Resolution
* **Computed Style Inlining:** Captures live CSS properties (`color`, `fill`, `stroke`, `opacity`, `stop-color`, etc.) directly onto the cloned SVG nodes so `currentColor` and stylesheet-driven icons look identical when isolated.
* **External & Local `<use>` Sprite Expansion:** Automatically fetches referenced external SVG sprite sheets (with in-memory caching) and resolves `<symbol>` / `<use>` references into standalone, self-contained `<svg>` markup.
* **Smart SVG Minification & Optimal Output:** Strips XML headers, comments, `<metadata>`, `<title>`, `<desc>`, editor namespaces (`inkscape`, `sodipodi`), and unreferenced `id` attributes while preserving active `url(#...)` gradients, masks, and clip paths.
* **Automatic Size Comparison:** Compresses SVGs to WebP when rasterization shrinks the payload, or automatically keeps the minified `data:image/svg+xml` URI whenever vector markup is smaller—while still letting you download a crisp `.png` on demand.
* **One-Click CSS & HTML Copy:** Copy the result directly as `background-image: url("...");`, raw Data URI, or the untouched original `<svg>` HTML.

### 2. Hover & Interactive State Capture
* **Automatic Dual-State Extraction:** When right-clicking a hovered icon or button, captures both the resting state and the `:hover` state—automatically batching them into the workspace with a `-hover` filename suffix whenever their rendered styles differ.
* **Offscreen Non-Hover Reconstruction:** Clones the target's ancestor chain offscreen with transitions disabled to read true resting styles without disrupting the live page.
* **Parent Container Backdrop Detection (CSS Masks):** For `currentColor` CSS masks whose own foreground stays unchanged while the parent button or link shifts `background-color` on `:hover`, automatically bakes the hover backdrop behind the masked icon.

### 3. CSS `mask-image` & Background Layer Baking
* **CSS Mask Color & Opacity Baking:** Detects `mask-image` / `-webkit-mask-image` icons (commonly used by Font Awesome, GitHub Octicons, and modern design systems), resolves `currentColor`, `background-color`, and element/pseudo-element `opacity`, and bakes them directly into the extracted SVG or PNG.
* **Sprite & Cropped Background Slicing:** Calculates `background-size`, `background-position`, and `background-repeat` to slice and render CSS sprite regions onto an offscreen canvas.

### 4. Icon Fonts, Pseudo-Elements & Emoji Glyphs
* **Pseudo-Element Extraction (`::before` / `::after`):** Decodes CSS `content` escape sequences (such as FontAwesome, Material Icons, Remix, Lucide, Tabler, Bootstrap Icons, etc.) and renders them at their exact computed font size, weight, and color onto a tightly cropped transparent PNG.
* **Unicode Symbols & Emoji:** Detects multi-codepoint emoji clusters (`\p{Extended_Pictographic}`) and symbol glyphs directly under the cursor using caret/range hit-testing and exports them as crisp, trimmed PNG Data URIs.

---

## Full Feature Set

### Flexible Input Methods
* **Context Menu Extraction:** Right-click any `<img>`, `<svg>`, `<canvas>`, CSS background/mask, icon font, emoji, or link (capturing both rest and `:hover` variants when present).
* **Drag & Drop:** Drop local files, image URLs, or HTML image snippets anywhere onto the encoder page—or drag a standalone image onto its own tab to encode immediately.
* **Clipboard Paste (`Ctrl+V`):** Paste copied images, screenshots, or direct image URLs straight into the window.
* **File Picker & Toolbar Action:** Click the extension icon on any direct image URL to encode it immediately, or open the workspace to batch-select files up to 10 MB.
* **CORS Bypass Fallback:** Automatically retries cross-origin image fetches through the extension service worker when page-level CORS blocks access.

### Compression, Resizing & Format Conversion
* **Live Compression Slider (`0%–100%`):** Adjust quality in real time across all loaded items—`0%` preserves lossless originals (and converts SVGs to lossless PNG), while `1%–100%` encodes to lossy WebP.
* **Metadata Stripping:** Automatically strips non-visual chunks (`iCCP`, `eXIf`, `tEXt`, `zTXt`, `iTXt`, `pHYs`, `tIME`) from lossless PNGs and removes `ICCP` chunks from WebP outputs to minimize Data URI byte size.
* **Max Dimension Scaling:** Downscale oversized assets (`2048px`, `1024px`, `512px`, `128px`, or `Original`) while preserving aspect ratio.
* **On-the-Fly PNG Export for Vector SVGs:** Even when an icon is kept as a compact `data:image/svg+xml` URI, clicking **Download** rasterizes it cleanly to `.png` at your chosen max dimension.

### Workspace & Persistence
* **Single-Tab Reuse:** Re-invoking the extension focuses your existing encoder tab instead of spawning duplicates.
* **SHA-256 Deduplication:** Hashes incoming file bytes and normalizes URLs so duplicate pastes or extractions bump and highlight the existing card rather than creating clutter.
* **IndexedDB Persistence:** Automatically saves encoded items, source files, and slider settings locally across browser restarts.

---

## Installation (Developer Mode)

1. Clone or download this repository.
2. Open `chrome://extensions/` in Chrome (or any Chromium-based browser).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the project directory.

---

## Project Structure

* `manifest.json` — Manifest V3 configuration, permissions, and script registration.
* `background.js` — Context menu setup, batch tab reuse/focus management, and CORS fallback fetching.
* `content.js` — Multi-pass DOM/Shadow DOM hit-testing, rest/hover state capture, SVG style/sprite serialization, CSS mask baking, and glyph/emoji rendering.
* `encoder.html` / `encoder.css` — Dark-themed encoder UI and responsive card layout.
* `encoder.js` — WebP/PNG/SVG optimization pipeline, SHA-256 deduplication, clipboard/drop handlers, and IndexedDB storage.
