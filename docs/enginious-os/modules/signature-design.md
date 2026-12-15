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
Floating sidebar panel and top bar on the canvas, page content in a rounded workspace panel at lg and above; Tracker and project pages use a wider content column (`data-os-wide`). Light and dark have equal treatment (sidebar follows the theme; the project band follows the theme: pale luminous teal with dark text in light, deep petrol in dark). The sidebar's active module is a filled brand pill, labels wrap to two lines (so "Company information" is not cut). Brand: light #1D5D6C / #20A7B0, dark #27CDD8 / #26798D; brand gradient is flat and vertical, no glow. Motion is CSS only (opacity, transform, colour), fully disabled under `prefers-reduced-motion`; the theme switch adds `os-theme-switching` to `<html>` for 260ms, and only when the person has not asked for reduced motion (both the toggle and the CSS rule check `prefers-reduced-motion`).

## 6. Tracker pilot
**Project header (band).** A client component (`project-header.tsx`). It is no longer an `os-chrome` token island: it uses `--os-band-*` variables defined per theme and original artwork `public/brand/os-band-dark.svg` / `os-band-light.svg` (4.8 KB each, about 1.5 KB gzipped, a CSS layer that fades out towards the text; no project, client or event is shown, no storage, no query). Secondary text and action links in the band use a stronger foreground so they hold 4.5:1 on the glow. On a phone the header is one row (back arrow, title on one line, a **Details** control with `aria-expanded`, `data-testid="project-details-toggle"`); the reference, the full title (also on the `title` attribute), the meta and the actions (Team, Feedback, Chat, Manage) open under it. Tabs are text-only on a phone, and the active mark is the single `.os-tab::after` bar.
**Priority strip.** Count chips (`os-tk-pill`), the top blocker and its next action as issue then arrow then action (a presentation-only split of the existing text; every count and deep link is unchanged), and an "All items" control for the breakdown. On a phone it is one line that leads with the words of the issue (the internal line id such as "L0008" stays in the accessible name and in the opened breakdown) and a one-line history for a closed project. Opened, a phone-only block (`data-testid="summary-full"`) shows the complete next step (line id, issue and action) and, for a closed project, every history count, as ordinary visible text (no hover, title or screen-reader-only text). Short ready-by dates are not split across lines, and the top bar's module label is hidden below 30rem (the logo and navigation stay).
**List.** Wide table from 80rem; below it each activation is a stacked row (title and owner, a mini status line for hardware, content and other work, then the full next action), so no row is cut into fragments at tablet widths. Sticky column header, grouped rows, clamped title (full title in the opened row).
**Phone first activation** starts at **357px** at 360x800 and at 390x844 (populated, empty and completed projects; target 360).
All data, permissions and logic are unchanged (component props and server calls are untouched).

## 7. Measured results (local stack, fictional data, production build; QA-corrections round)
* `signature-visual.mjs`: 12 viewports x 2 themes. Whole-app matrix (14 pages, 336 captures, before the last two CSS refinements): 312 PASS, 24 SKIP (Finance: the local fixture gives that person no access, a fixture gap), **0 FAIL**. After the last refinements the Tracker, empty Tracker, Projects, My Day, Sales and Inventory were re-run (144 captures, 144 PASS) and the completed project alone (24 of 24 PASS). Each capture asserts the right page loaded, no overflow, no clipped or covered controls, no console errors, and for the Tracker the first-activation and visible-row targets (first activation 357px at 360 and 390 wide; 6 rows at 1366x900).
* `signature-interaction.mjs`: **25 passed, 0 failed, 0 skipped** (real Tab, Enter, Space, Escape; record panel from the keyboard; Chat and JARVIS (local simulated fixture) open one at a time, inside the window, Escape returns focus, no floating button covers a Tracker control; phone Details control; Chat panel at 360, 390, 768, 1024 and 1366; floating controls at least 44px and above the bottom bar; reduced motion for theme change, drawer and row open).
* `signature-contrast.mjs` (rendered pixels behind every text run in the band, tabs, strip, toolbar and sidebar active item): **34 of 34 pass** at 360, 390, 639, 640, 768, 1024 and 1366 in light and dark. It found real failures on the first run (action links, tab text and the priority label over the artwork, 3.0 to 4.4:1), fixed in this round.
* `project-tracker-flow.mjs`: 25 of 25. One existing assertion ("nothing clipped") now ignores text that is deliberately ellipsised inside the one-line phone strip's `<summary>`; every other element is still checked, and the full text is in the breakdown that opens.
* `tsc`, `eslint` (0 warnings) and the whole `vitest` suite (402 files, 4619 tests) pass.
* Bundle (same method on both builds): JS 4930 to 4882 KB raw, 1396 to 1380 KB gzip, 172 to 171 files; CSS 139 to 159 KB raw, 24 to 28 KB gzip. Extra assets: two SVGs of 4.8 KB (1.5 KB gzip), one requested per theme on project pages.
* Load, median of 5, local, JARVIS fixture on, same method: baseline Tracker 1054 ms, My Day 948, Inventory 858; now 1040, 965, 843 (equal within noise).

## 8. Known limitations and intentional deviations (see also the PR)
* Not built because each adds data or behaviour: activation thumbnails, Overview/Sheet toggle, per-zone collapse, the aggregate count line.
* The prototype's event imagery is not used; the band uses original abstract artwork only.
* Tablet header: the band actions wrap to a second row at 1024 (readable, not compacted further).
* The JARVIS panel, when open at desktop width, overlaps the top-bar clock and theme controls (Escape closes it). Pre-existing placement, outside this brief; not changed.
* The completed-project check changes the throwaway database (completing a project cancels its open requirements); reseed afterwards. The harness warns of this and restores only the project status.
* Pre-existing, unchanged: `operations` and login contain text under 12px; `my-day-checks` (3), `rollout-checks` (timeout) and `overflow-audit` (enquiry panel tab strip at 390) fail identically on the baseline build. `contrast-audit.mjs` (whole app) still does not finish in 10 minutes; use `signature-contrast.mjs` for the header.
* **Unverified:** signed-in Preview and a real phone (owner), JARVIS on a real provider, the Finance page (fixture gap), `/tv` pixel comparison (isolation asserted in source only), the final CSS refinements on pages other than the Tracker and Projects (covered by the earlier whole-app matrix only).

## 9. Carried to the dedicated Projects design stage (not S1)
The approved V3.1.1 reference is a larger ambition than this foundation. The teal line artwork here is an **interim, lightweight foundation** (two 4.8 KB SVGs), not the destination. The Projects design stage must still deliver, from V3.1.1:
* Immersive, project-specific header artwork (without a fictional event shown as a client's project).
* Layered and floating workspace surfaces with refined visual depth and shadows.
* Purposeful hover, press and opening transitions (reduced motion respected).
* Brand-specific visual treatment.
* Activation reference thumbnails when the data supports them.
* Equivalent visual quality in the light and dark themes.
S1 introduces no image upload, no storage change, no new data model and no Sheet; those belong to the stages that own them.
