# ENGINIOUS OS: product branding

The product identity is **ENGINIOUS OS**, "a product of ENGINIOUS". It is made from the company's original logo file, not redrawn.

## What the assets are

| File | Use |
| --- | --- |
| `apps/web/public/brand/enginious-os-lockup-dark.png` | Compact horizontal lockup (symbol, ENGINIOUS, OS) for dark surfaces: the navigation sidebar and the sign-in pages (through `OsLogo`). 772 × 124. |
| `apps/web/public/brand/enginious-os-lockup-light.png` | The same lockup for light surfaces (original colours). |
| `apps/web/public/brand/enginious-os-symbol-dark.png` | The symbol alone, small: the collapsed navigation and the phone top bar. |
| `apps/web/src/app/icon.png` | Small browser tab icon (256 px), built from the symbol by `build-os-lockups.mjs`. Unchanged by the app icon. |
| `apps/web/public/pwa/icon-192.png`, `icon-512.png` | **Installed-app launcher icon** (Obsidian Glass, rounded, transparent corners), from `scripts/brand/build-os-app-icons.mjs`. Listed in the web app manifest as purpose `any`. |
| `apps/web/public/pwa/icon-maskable-512.png` | The same artwork, full-bleed navy, scaled to 80% so it survives circular and rounded masks (purpose `maskable`, kept separate on purpose). |
| `apps/web/src/app/apple-icon.png` | 180 px Apple touch icon (full-bleed, no transparency). Now written by `build-os-app-icons.mjs`; `build-os-lockups.mjs` no longer touches it, so rebuilding the lockups cannot revert it. |
| `apps/web/public/brand/os-header-art.svg` | Decorative artwork behind page headers. Contains no text; headings, numbers and controls stay real HTML. |
| `apps/web/public/brand/enginious-logo.png` | The **original** company logo. Unchanged; it is the source for everything above. |

`<OsLogo>` (`components/brand/os-logo.tsx`) renders the lockup on the sign-in pages; the navigation uses the same files directly. `endorsement` adds the written line "A product of ENGINIOUS" (real text, so it scales and is read by assistive technology); it is used on the sign-in page and is available for an About screen.

## How they were made

`node scripts/brand/build-os-lockups.mjs` rebuilds every file from `enginious-logo.png`:

- The symbol and the ENGINIOUS lettering are the **original pixels**, cropped and scaled. Nothing is traced or auto-converted.
- "OS" is made from the original lettering's own **O** and **S** (the 7th and 9th letters of ENGINIOUS), recoloured to the accent, so the weight, curves and spacing match the company wordmark exactly.
- The only shapes drawn are four thin corner brackets around "OS" (plain rectangles).
- For dark surfaces the lettering is made white using its own transparency, and the symbol's two original tones are mapped to two brighter tones with the same shading. The light version keeps the original colours.

The crop rectangles and letter positions are measured constants at the top of the script.

## The installed-app icon (Stage 6A)

`node scripts/brand/build-os-app-icons.mjs` builds the launcher icons from the **original logo pixels** (never the mockup, no tracing; the mockup's pale backdrop and outer shadow are not reproduced): a deep-navy base with a broad soft curved glass reflection sweeping from the upper-left corner (fading before the dark centre, so the symbol and letters are never washed) and, on the rounded 192/512 icons only, a fine bevelled rim (thin light cyan/blue border, brighter at top-left and bottom-right) with a small specular glint at the top-left and a fainter one at the lower-right; the full-bleed maskable and Apple icons keep only a subtle reflection and no rim or glint, so a platform mask never crops a ring; the two-tone symbol (original pixels, brighter cyan tones so it reads on navy); "OS" from the original O and S glyphs in cyan; and **four corner brackets around OS in solid Champagne `#EBC58D`, which is used for those brackets only, and only in the app icon** (the master logo, the lockups and the sign-in pages are unchanged). `apps/web/src/lib/pwa/icons.test.ts` checks sizes, transparency, the maskable safe area and that champagne appears only in the bracket area.

Limits: the source is a 464 × 289 raster, so the 512 icon draws the symbol about 1.33x its source size (slight softening of the thin ring and node circles, no ringing; no 1024 master is produced for that reason). At 24 px only the symbol reads; OS and the brackets read from about 40 px. A vector master from the designer would remove the limit. The small tab favicon (`icon.png`) is unchanged.

## Known limits

- The original logo is a **464 × 289 raster**, and no vector or editable-lettering file is in the repository. The lockups are therefore raster too. They are generated large enough for a 30 px-high lockup at 2× density; they will look soft if enlarged much beyond that.
- A true vector lockup needs the original vector artwork from the designer. Dropping it in means replacing the five files above (and re-pointing `OsLogo`); nothing else depends on how they were made.
- The logo reference image supplied for the redesign was used only as a visual guide. It was not pasted into the app and not traced.

## What did not change

Repository names, the database project, environment variables and URLs keep their current names. Only what people see (navigation, sign-in, icons) changed.
