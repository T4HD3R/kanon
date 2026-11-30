# Kanon — Brand & Logo Guidelines

## 1. The Mark (**Canon Counterpoint**)

- **Idea**: Two identical stepped architectural rules interlocked in strict 180° counterpoint across a uniform negative-space datum—expressing the Greek _kanon_ (measuring rule) and musical canon (a second voice faithfully following the leading theme without drift).
- **Semantic roles**:
  - **Upper beam** (Datum Vermilion in color variants): the canonical source of truth (`DESIGN.md` and CSS `@theme` tokens).
  - **Lower beam + `Kanon` wordmark** (Kanon Ink / Kanon Chalk): the codebase and AI agent output aligned faithfully beneath the datum.
- **Approved versions** (`docs/assets/`):

| Asset                                 | Role                                                            |
| :------------------------------------ | :-------------------------------------------------------------- |
| `kanon-logo-horizontal-color.svg`     | Primary lockup on light backgrounds (`#FFFFFF` / `#FAFAFA`)     |
| `kanon-logo-horizontal-dark.svg`      | Primary lockup on dark backgrounds (`#09090B` / `#111114`)      |
| `kanon-logo-horizontal-black.svg`     | One-color dark monochrome (print, monochrome UI)                |
| `kanon-logo-horizontal-white.svg`     | One-color reversed monochrome (dark photos, stickers)           |
| `kanon-logo-stacked-color.svg`        | Vertical / hero lockup on light backgrounds                     |
| `kanon-logo-stacked-dark.svg`         | Vertical / hero lockup on dark backgrounds                      |
| `kanon-symbol-color.svg`              | Standalone symbol on light backgrounds                          |
| `kanon-symbol-dark.svg`               | Standalone symbol on dark backgrounds (irradiation-compensated) |
| `kanon-symbol-black.svg`              | One-color ink symbol                                            |
| `kanon-symbol-white.svg`              | One-color reversed symbol (irradiation-compensated)             |
| `kanon-symbol-mono-d9381e.svg`        | One-color Datum Vermilion accent symbol                         |
| `kanon-symbol-small.svg`              | Small-size optical cut (`16–32 px`)                             |
| `kanon-wordmark-black.svg` / `-white` | Standalone wordmark                                             |
| `icons/*`                             | `favicon.svg`, `favicon.ico`, PNG icons, `site.webmanifest`     |

## 2. Clear Space & Optical Cuts

- Maintain a minimum clear zone of **0.5× the symbol height** (equivalent to **2× the beam thickness**) on all four sides of any lockup or standalone symbol. Never use a fixed pixel margin across scales.
- **Dark-mode irradiation**: Always use the `-dark` or `-white` files on dark surfaces. Their strokes are optically thinned (`38` vs `40` units) so luminous edges do not bloom heavier than the light-mode mark.
- **Small sizes**: Below `32 px`, use `docs/assets/icons/favicon.svg` (or `kanon-symbol-small.svg`) where bars and channels are widened for pixel-grid clarity.

## 3. Minimum Size

| Version           | Screen                          | Print   |
| :---------------- | :------------------------------ | :------ |
| Horizontal lockup | `96 px` wide (`28 px` tall min) | `25 mm` |
| Stacked lockup    | `72 px` wide                    | `20 mm` |
| Symbol only       | `16 px` (use `icons/favicon.*`) | `6 mm`  |

## 4. Color Palette

| Name                 | HEX       | RGB           | CMYK          | Pantone (approx.) | Contrast              | Role                                    |
| :------------------- | :-------- | :------------ | :------------ | :---------------- | :-------------------- | :-------------------------------------- |
| **Kanon Ink**        | `#18181B` | `24 24 27`    | `75 68 62 82` | Black 6 C         | `17.9:1` on `#FFF`    | Primary foreground, wordmark, mono mark |
| **Kanon Chalk**      | `#FAFAFA` | `250 250 250` | `0 0 0 2`     | Cool Gray 1 C     | `18.8:1` on `#09090B` | Dark-mode foreground, reversed wordmark |
| **Kanon Obsidian**   | `#09090B` | `9 9 11`      | `78 72 66 88` | Neutral Black C   | —                     | Dark canvas, app-icon & favicon tile    |
| **Datum Vermilion**  | `#D9381E` | `217 56 30`   | `0 84 92 10`  | 485 C             | `4.92:1` on `#FFF`    | Upper canon beam (light mode)           |
| **Datum Vermilion†** | `#F25438` | `242 84 56`   | `0 76 82 0`   | 1788 C            | `5.86:1` on `#09090B` | Upper canon beam (dark mode)            |

_(Pantone values are approximations; proof against a physical swatch book before commercial print runs.)_

**Approved pairings**:

- Light surfaces (`#FFFFFF`, `#FAFAFA`, `#F4F4F5`): `*-color.svg` or `*-black.svg`.
- Dark surfaces (`#09090B`, `#111114`, `#18181B`): `*-dark.svg` or `*-white.svg`.
- Busy photography or colored banners: use the solid-tile `icons/favicon.svg` container or one-color `*-white.svg` / `*-black.svg`.

## 5. Typography & Licensing

- **Logo wordmark (`Kanon`)**: 100% custom-constructed geometric vector `<path>` outlines inspired by mid-century American architectural geometric grotesks (tall x-height, branching `K` leg, double-storey `a`, wide circular `o`, optical kerning). Zero `<text>` elements and zero commercial font dependencies. Never recreate the wordmark by typing it in a stock font.
- **UI & Documentation pairing**: System sans-serif stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`) for prose and `ui-monospace, SFMono-Regular, Menlo, monospace` for CLI output, tokens, and rule IDs.

## 6. Don'ts

- Do not stretch, skew, rotate, or flip the two canon beams independently.
- Do not add drop shadows, outer glows, gradients, or outlines to the mark.
- Do not recolor the two beams outside the approved Ink / Chalk / Datum Vermilion tokens.
- Do not place the light-mode `*-color.svg` on dark backgrounds (use `*-dark.svg` instead).
- Do not rearrange or rescale the symbol relative to the wordmark inside a lockup.
