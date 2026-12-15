# ENGINIOUS Signature design system (Phase 1B, stage S1)

Status: **draft pull request, not merged; no migration, no SQL, no dependency; nothing applied to the hosted database; Production not deployed; Preview acceptance by the owner pending.** Written from the code on branch `claude/s1-signature-foundation`; the owner has not yet seen it in a signed-in Preview. Design references: V3.1 (frozen visual reference) and V3.1.1 (implementation reference, QA-corrected). Stages S2 to S7 (module roll-out, the 529 text-size classes, Sheet) are **not started**.

## 1. What S1 covers
Design tokens and standards; application shell; sidebar; top bar and global controls; theme treatment; floating Chat and JARVIS positions; a complete pilot of the Projects Tracker Overview. It does **not** convert the 529 `text-[Npx]` classes (S3), does not touch auth pages or `/tv`, and adds no Sheet button.

## 2. Where it lives (source)
| Piece | Path |
|---|---|
| Layout tokens, shell, band, Tracker, motion, focus, reduced motion | `apps/web/src/app/os-signature.css` (imported in `app/layout.tsx` after `os-design.css`) |
| Palette (V3.1.1 colours as HSL) | `apps/web/src/app/os-design.css`: blocks `html:not([data-theme="light"]):has(.os-signature)` and `html[data-theme="light"]:has(.os-signature)`; `.os-chrome` |
| Shell marker | `components/nav/app-shell.tsx`: root `<div class="os-signature ...">` |
| Sidebar, top bar, bottom bar | `components/nav/sidebar-nav.tsx`, `shell-chrome.tsx`, `command-palette.tsx`, `clock-chip.tsx`, `rail-popover.tsx` |
| Floating controls | `components/chat/chat-launcher.tsx`, `components/jarvis/jarvis-launcher.tsx`, `components/workspace/side-panel.tsx` |
| Project band and tabs | `components/projects/project-header.tsx`, `project-tabs.tsx`, `app/(app)/projects/[id]/layout.tsx` |
| Tracker | `components/projects/delivery/tracker-list.tsx`, `plan-summary.tsx` |
| Guards | `app/os-signature.test.ts`, `app/theme-contrast.test.ts` (Signature palettes added) |

## 3. Scope rule (important)
Everything Signature is keyed on **`.os-signature`**, drawn only by `AppShell`. The sign-in pages also use the `os-v2` class, so `os-v2` is **not** used as a scope. Result: auth pages, `/tv` and any page without the shell keep their sizing and colours (login was pixel-compared with the baseline at 1366x900 and 390x844 in both themes; the only difference is the dev-server badge). `os-signature.test.ts` fails if a density or palette rule is keyed on `.os-v2`.

## 4. Sizing method
* Desktop root size is `calc(100% * var(--os-scale))` with `--os-scale: .9` (14.4px at the default 16px; a percentage, so browser font-size preferences still apply). Tablet (up to 63.99rem) is .95, phone (up to 39.99rem) is 1 (unchanged).
* No CSS `zoom`, no `transform: scale`, no change to Tailwind breakpoints (media queries in `rem` follow the browser's initial size, not the scaled root).
* `--text-xs` is `max(12px, .75rem)`; badge, pill and avatar text have a 12px floor.
* Shared tokens: `--os-header-h`, `--os-sidebar-w`, `--os-rail-w`, `--os-gap`, `--os-pad`, `--os-bottomnav-h`, `--os-fab*`, radii, control heights, motion (`--os-dur*`, `--os-ease`), shadows. The 64px dialog offset in `os-design.css` and `lg:top-16` on the side panel were removed in favour of `--os-header-h`.

## 5. Shell, theme, motion
Floating sidebar panel and top bar on the canvas, page content in a rounded workspace panel at lg and above; Tracker and project pages use a wider content column (`data-os-wide`). Light and dark have equal treatment (sidebar follows the theme; the project band is dark in both). Brand: light #1D5D6C / #20A7B0, dark #27CDD8 / #26798D; brand gradient is flat and vertical, no glow. Motion is CSS only (opacity, transform, colour), fully disabled under `prefers-reduced-motion`; the theme switch adds `os-theme-switching` to `<html>` for 260ms.

## 6. Tracker pilot
Band with title, actions and tabs; alert strip with severity; filter chips; sticky column header (directly under the top bar); grouped rows with avatar, clamped title (full title in the opened row), progress, owner, dates; row open state. Columns are flexible below 80rem (`--cols-fit`) so there is no horizontal overflow at 768 to 1152. All data, permissions and Phase 1 logic corrections are unchanged (component props and server calls are untouched).

## 7. Measured results (local stack, fictional data, production build)
* 12 viewports x 2 themes x 14 pages = 336 captures: **0 page overflow**; text under 12px: same 4 pages-viewports as the baseline (Operations and login, both pre-existing, not touched); console errors none.
* Tracker rows fully visible (dark), baseline to now: 768: 2 to 4; 1024: 1 to 2; 1101: 1 to 2; 1152: 1 to 3; 1280: 2 to 4; **1366: 4 to 6**; 1440: 4 to 6; 1536: 5 to 7; 1920: 8 to 8; 390: 1 to 1; 360: 0 to 0.
* `signature-interaction.mjs`: 14 of 14 (real Tab, Enter, Space, Escape; focus ring; sticky header; theme toggle; palette focus return; reduced motion; floating controls inside the window, no overlap, above the phone bottom bar, at least 44px).
* Bundle: JS 4930 KB raw / 1520 KB gzip, identical to baseline (172 files); CSS 139 to 154 KB raw, 25 to 28 KB gzip.
* Load (median of 5, local, indicative only): Tracker 305 to 279 ms; My Day 378 to 241 ms; Inventory 206 to 212 ms.

## 8. Known limitations and intentional deviations (see also the PR)
* **Phone first activation is not within 360 CSS px** (first Tracker row top is about 591px at 390x844, unchanged from the baseline). Needs a restructure of the phone card; left for a later stage.
* Not built because each adds data or behaviour: activation thumbnails, Overview/Sheet toggle, per-zone collapse, the aggregate count line.
* The band uses the existing shared `public/brand/os-header-art.svg` (15 KB, project pages and heroes only); no new images, no base64, no external image service.
* Pre-existing, unchanged: `operations` and login contain text under 12px; `my-day-checks` (3), `rollout-checks` (timeout) and `overflow-audit` (enquiry panel tab strip at 390) fail identically on the baseline build.
* `contrast-audit.mjs` did not finish inside its 10-minute limit; contrast is covered by `theme-contrast.test.ts` (Signature palettes) and not re-measured on every rendered page.
* Not run: signed-in Preview, real phone, JARVIS (not available locally), record side panel from the keyboard (no linked enquiry rows in the seed; it was checked by screenshot in dev only), `/tv` pixel comparison (isolation is asserted in source only), Arabic names and light-image artwork cases.
