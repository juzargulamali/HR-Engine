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
**Phone first activation** (measured top of the first row, final metrics JSON): populated Tracker **357px**, Tracker without requirements **335px**, completed Tracker **359px**, at both 360x800 and 390x844 (target 360; all three pass).
All data, permissions and logic are unchanged (component props and server calls are untouched).

## 7. Measured results (local stack, fictional data, production build; scoped correction round after the final QA round)
* `signature-visual.mjs` whole app: 14 pages x 12 viewports x 2 themes = **336 captures, 336 PASS, 0 SKIP, 0 FAIL** (raw JSON in the evidence ZIP). Finance runs as the fictional Finance person `hr1@` through the same local-only grant `seed/budget.sh` writes (no application permission changed). The harness now inserts that grant **only when Finance is among the requested pages**, never overwrites an existing grant (the run says `existing grant kept`), and deletes exactly the row it inserted when the run ends; a Tracker-only run touches nothing. The 48 "named pre-existing exceptions" are the known Operations and login text-size cases, unchanged. The completed project alone: 24 of 24 PASS. Each capture asserts the right page loaded, no overflow, no clipped or covered controls, no console errors, and for the Tracker the first-activation and row targets (6 rows at 1366x900).
* `signature-interaction.mjs`: **35 passed, 0 failed, 0 skipped**: real Tab, Enter, Space, Escape; the record panel opened from a real record link, which the harness tags, with focus returning to **that same DOM node** (an equivalent remounted link is accepted only if href, position among links sharing the href, text and row all match; in the local data one link has that href, so the same node is what was seen); the Tracker search hint fits its box at 360, 390, 768 and 1024 ("Search" under 640px, "Search activations" from 640px; accessible label unchanged); Chat and JARVIS (local simulated fixture); phone Details control; floating controls; reduced motion; and, at 360 and 390, the opened priority breakdown shows in full and visibly what the one-line strip cuts (blocker with its action, activations needing requirements, a completed project with cancelled and unfinished counts and no equipment outstanding).
* `plan-summary-full.test.tsx` (unit): the same five states including **equipment still out**, which has no browser fixture (no issued equipment in the local data): that state is covered by the unit test only.
* `signature-contrast.mjs`: **102 of 102** after replacing the class-name exclusion (`[class*='sr-only']`, which wrongly skipped `max-sm:sr-only` text that is visible on a desktop) with computed visibility (display, visibility, an ancestor clipped to about 1px, `[hidden]`, `[inert]`); visible `aria-hidden` text is now measured. Proof: in the critical state the priority heading, the line ID (L0008) and the next action are each sampled from 640px up (strip samples rose from 6 to 15, lowest ratio 5.19:1) and are **not** sampled at 360, 390 and 639px where they are clipped; the audit fails in either direction. Coverage: (7 widths x 2 themes x critical, warning and history states, strip closed, strip open and details open). The result lists samples per component (header, tabs, Details control, strip, breakdown, toolbar, active sidebar parent and child); a required component with zero samples fails. It found real failures this round (red and amber count chips on the tinted strip in light, 4.2 to 4.5:1), fixed.
* `project-tracker-flow.mjs`: 25 of 25, with the same computed-visibility rule in place of class matching. Its "nothing clipped" assertion exempts only the two phone strip elements (`summary-next`, `summary-history`) at 639px and below; every other element is still checked.
* `tsc`, `eslint` (0 warnings) and the whole `vitest` suite (403 files, 4624 tests) pass.
* Bundle and load: unchanged from the previous round within noise (two 4.8 KB SVGs; CSS about 28 KB gzip).

* **Finding from the corrected visibility audit (fixed):** the shared table header (`text-[13px]`, `max-lg:sr-only` on a phone) rendered at 11.7px at desktop density on the Projects and Employees lists (36 captures). `.os-signature th.text-[13px]` now holds those headers at the 12px floor (`os-signature.css`); both pages pass again. This is the only visual change of the round.
* Mobile search hint: below 640px the Tracker search box shows "Search" instead of the cut-off "Search activatio…" (`tracker-list.tsx`, `usePhoneWidth`); the label read by assistive technology, the box sizes and the toolbar layout are unchanged.

## 8. Known limitations and intentional deviations (see also the PR)
* Not built because each adds data or behaviour: activation thumbnails, Overview/Sheet toggle, per-zone collapse, the aggregate count line.
* The prototype's event imagery is not used; the band uses original abstract artwork only.
* Tablet header: the band actions wrap to a second row at 1024 (readable, not compacted further).
* The JARVIS panel, when open at desktop width, overlaps the top-bar clock and theme controls (Escape closes it). Pre-existing placement, outside this brief; not changed.
* The completed-project check changes the throwaway database (completing a project cancels its open requirements); reseed afterwards. The harness warns of this and restores only the project status.
* Pre-existing, unchanged: `operations` and login contain text under 12px; `my-day-checks` (3), `rollout-checks` (timeout) and `overflow-audit` (enquiry panel tab strip at 390) fail identically on the baseline build. `contrast-audit.mjs` (whole app) still does not finish in 10 minutes; use `signature-contrast.mjs` for the header.
* **Unverified:** signed-in Preview and a real phone (owner), JARVIS on a real provider, equipment-still-out in a real browser (unit-tested only), `/tv` pixel comparison (isolation asserted in source only), the final CSS refinements on pages other than the Tracker and Projects (covered by the earlier whole-app matrix only).

## 9. Carried to the dedicated Projects design stage (not S1)
The approved V3.1.1 reference is a larger ambition than this foundation. The teal line artwork here is an **interim, lightweight foundation** (two 4.8 KB SVGs), not the destination. The Projects design stage must still deliver, from V3.1.1:
* Immersive, project-specific header artwork (without a fictional event shown as a client's project).
* Layered and floating workspace surfaces with refined visual depth and shadows.
* Purposeful hover, press and opening transitions (reduced motion respected).
* Brand-specific visual treatment.
* Activation reference thumbnails when the data supports them.
* Equivalent visual quality in the light and dark themes.
S1 introduces no image upload, no storage change, no new data model and no Sheet; those belong to the stages that own them.

## 10. Stage log (S2 to S7, stacked draft PRs; each entry lists only that stage's delta)

### S2. Shared components and interaction (branch `claude/s2-shared-components`, base S1 head `5cec0faa`)
Source: `apps/web/src/components/ui/*`, `components/workspace/side-panel.tsx`, `components/os/choice-menu.tsx`. No props or semantics changed.
* **Focus returns to the actual opener, never a lookup by href or label.** Modal records the element that had focus when it opened and refocuses it on close (the dialog unmounts, so the browser's own restore never ran); DropdownMenu returns to the control actually pressed (a trigger with several controls, or two menus with the same label, now work) and also after choosing an item; the side panel stores the element itself and never `document.body`. Tests with two triggers sharing one href or label: `ui/focus-return.test.tsx` (14 tests), `workspace/side-panel.test.tsx`.
* **Long values and hit areas.** Modal and drawer titles/descriptions wrap or truncate; close buttons are 40px with a visible focus ring; inputs, selects, buttons and segmented tabs get a 40px minimum height on touch pointers (`pointer-coarse:`); tooltips wrap at 16rem; badges and empty states wrap; select values truncate; an invalid input shows its error ring.
* **Keyboard.** SegmentedControl is one tab stop with Arrow/Home/End; an Escape on a hover-opened InfoHint no longer reopens it; the InfoHint popover is drawn inside an open `<dialog>` (it sat under the top layer before); TableLabels watches the whole table, so a replaced `<tbody>` keeps its column labels; OsChoiceMenu shows "Could not save. The old value is kept; try again." if the save throws instead of staying on "Saving...".
* **Not done (carried):** the SidePanel has no Tab trap (it is `aria-modal="false"` on purpose, the list stays usable on desktop; a phone-only trap or `inert` list is a decision for S5/S7); Button has no loading state; the scrollable Table wrapper is not keyboard-focusable; nested Escape (drawer over modal, InfoHint inside a dialog) closes both; Tooltip is CSS-only with no Escape dismissal; no real-device touch check. Light/dark rendering of the changed classes was checked through the existing visual matrix only where noted in the S7 report.
* Verification at this stage (local, fictional data, production build of this tree): tsc and eslint clean, vitest 404 files / 4636 tests, `signature-interaction.mjs` 33 passed, 0 failed, 1 skipped (`WITH_COMPLETED=0`).
