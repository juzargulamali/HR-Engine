# Installable app (PWA): Enginious OS on a desktop or phone (Stage 6A, Session A)

**Status.** Draft PR from `claude/stage-6a-pwa` on `main` `5fc5fa3e54ddf8d0d70cc770f697956ea0b38bf3` (the merge of #134). Not merged. Four facts kept apart: merged: no; required CI on the exact head: recorded in the PR body; hosted database: not applicable (no migration, no SQL); Production: not deployed, not verified. Everything here was verified locally on a production build (`next build` + `next start`, local stack, fictional accounts) with **simulated** devices (Playwright Chromium emulation). **No physical Windows, macOS, iPhone, iPad or Android device was used: those are `Unverified` (section 9).** Staff distribution (QR, announcement) and the permanent-address cutover are **pending the owner** (section 7).

Sources: `apps/web/src/app/manifest.ts`, `apps/web/src/lib/pwa/{config,platform}.ts`, `apps/web/src/components/pwa/{install-sheet,connection-status}.tsx`, `apps/web/src/components/nav/user-menu.tsx`, `apps/web/src/app/(app)/layout.tsx`, `apps/web/src/app/layout.tsx`, `apps/web/src/proxy.ts`, `scripts/brand/build-os-app-icons.mjs`, `apps/web/public/pwa/`, `apps/web/os-shell-checks/pwa-flow.mjs` and `pwa-update-flow.mjs`.

## 1. What it is and what it is not

Installing is **optional**. The app works in a browser tab exactly as before. Installing adds an icon that opens My Day (`/`) in its own window, with four quick actions. It is **online-first**: there is **no service worker** (decision: the brief makes one optional; none is needed for installability on the targeted browsers, and not having one removes the risk of stale caches of authenticated screens). Consequences: no offline cold start (the browser's own offline page shows if the app is launched with no network), nothing cached by the app, and nothing to retire. If a worker is ever added it must be narrow, versioned and removable; that would be a new change with its own review.

## 2. Identity and launch (`app/manifest.ts`, served at `/manifest.webmanifest`)

| Field | Value |
|---|---|
| `name` / `short_name` | Enginious OS / Enginious OS |
| `id`, `start_url`, `scope` | `/` , `/` , `/` (relative; clean start URL, no tokens, no user or company data, no Preview host) |
| `display` | `standalone` |
| `theme_color`, `background_color` | `#0b1624` (deep navy; the OS draws the brief launch splash from name, icon and background; the app adds no extra splash) |
| `icons` | `/pwa/icon-192.png`, `/pwa/icon-512.png` (any), `/pwa/icon-maskable-512.png` (maskable) |
| `shortcuts` | Clock In / Out `/attendance-clock`; My Work `/projects/work`; Approvals `/approvals`; Scan QR `/inventory/scan` |

`layout.tsx` adds `applicationName`, `appleWebApp` (capable, title, status bar) and `viewport.themeColor`. The Apple touch icon is `app/apple-icon.png` (180). The small tab favicon (`app/icon.png`) is unchanged; no conflicting icon metadata was added.

**Sign-in on launch.** The installed app opens `/`. A valid session is reused (cookies are the browser's own; nothing is copied); otherwise the normal sign-in appears, with the existing `?next=` return. Sign-in, password recovery, local and all-device sign-out, company switching, deactivation and expiry are the existing code paths and were not changed.

## 3. Quick actions

Each shortcut is only a link to an existing screen. They never clock in or out, approve, or start the camera. Access is enforced by the screens as before: signed-out visitors go to sign-in; a person without the module sees the existing denied view; an office-display (TV) session is kept on `/tv` by the proxy (`lib/operations-tv/gate.ts`). Labels are generic: no counts or personal data. Verified in `pwa-flow.mjs` (employee: all four open; Scan QR does not start the camera; Clock writes no attendance row; display session: all four end on `/tv`).

## 4. The proxy (`apps/web/src/proxy.ts`)

The matcher gained **one** exact exclusion, `manifest\.webmanifest$`, so the browser can read the manifest before sign-in with the right type (`application/manifest+json`) and no redirect. The icons are already covered by the existing static image exclusion (`.png`). No worker file exists, so none is excluded (`/sw.js` and `/service-worker.js` are not served: they redirect to sign-in). No broad exception was added; `/api/*`, the app screens and `/tv` stay behind the proxy and the display restrictions. Tests: `src/proxy-matcher.test.ts` ("installable app" cases), `src/app/manifest.test.ts`.

## 5. Install entry and sheet (`components/pwa/install-sheet.tsx`, `lib/pwa/platform.ts`)

* One **Install Enginious OS** item in the existing account menu (`UserMenu`, desktop sidebar and the phone drawer). Choosing it closes the menu and opens a lightweight sheet (portal to `document.body`, because a closed menu is inert).
* The sheet shows the steps for the detected device first and the other devices under "Show other devices": Edge/Chrome on Windows, Safari Add to Dock (compatible Macs), Chrome on macOS, Safari Add to Home Screen on iPhone and iPad (iPadOS reporting as a Mac is told apart by touch points), Chrome on Android, and a generic fallback. iPhone/iPad in a non-Safari browser is told to use Safari.
* **Install now** appears only after the browser has fired `beforeinstallprompt`, and only starts the browser's own prompt when the person presses it. Nothing installs, prompts or nags by itself; closing the sheet leaves nothing behind.
* The entry is hidden in standalone display (`display-mode: standalone`, window-controls-overlay, or iOS `navigator.standalone`) and after `appinstalled`. The sheet never claims "installed" unless the browser reported it.
* **Phone QR.** Drawn only when `NEXT_PUBLIC_STAFF_INSTALL_URL` holds a plain `https://host/` address (`approvedStaffInstallUrl`: no credentials, path, query or hash; http refused). It is **unset**, so staff see no QR until the owner approves the permanent address and sets it. It is never derived from the host header, current page or a Preview URL, carries no session, and is not the attendance QR. The camera is not involved (scanning is done by the phone's own camera app). Drawn in the browser with the existing `qrcode` package. Proof: unit test (draws a code for a local test address) and `pwa-flow.mjs` decodes a generated PNG with `jsqr` to exactly the test address.

## 6. Reliability

* **Offline / lost connection** (`connection-status.tsx`, mounted in `(app)/layout.tsx`): a red bar "You are offline. Nothing you do now is saved or sent. Reconnect, then check the page before trying again." from `navigator.onLine` events; it clears on reconnect. Nothing is queued: no offline clocking, approvals, uploads or automatic resubmission. After an interrupted action the person is told to check the page (server state) before retrying.
* **New version.** One request to the existing public `/api/release-capability` (returns only the commit id) on **return to the foreground**, at most once per 30 minutes, never on a timer. If the server's build differs from the build the page was loaded with, a bar "A new version of Enginious OS is ready. Refresh when you are ready" appears. It **never reloads by itself**. Builds that do not report a revision (local without `VERCEL_GIT_COMMIT_SHA`) show nothing. Stale-asset recovery is the normal Next.js behaviour on the next navigation or a refresh.
* Verified A to B (`pwa-update-flow.mjs`, server restarted with a different `VERCEL_GIT_COMMIT_SHA` on the same address): no notice and no reload while working; the notice appears on return; Refresh loads build B and keeps the session.

## 7. Distribution and domain cutover (PENDING: owner)

Use the current address for internal testing only. **Do not announce, QR-promote or ask staff to install until the owner confirms the permanent address.** Installed apps are tied to their origin: moving the address means staff install again. Cutover check (owner, after the address is final): sign-in and recovery links land on the new address; launch opens My Day; the four shortcuts open the right screens; the manifest and icons load before sign-in on the new address; set `NEXT_PUBLIC_STAFF_INSTALL_URL` to the final `https://` address and redeploy; scan the QR on a phone; run the device card (section 9) on the new address. Nothing in this PR changes domains, DNS, Supabase or deployment configuration.

## 8. Notifications (simulation only)

Seven categories are modelled in `apps/web/src/lib/notifications-sim/` (harness, rules, tests) with synthetic events and a local test double; **no real permission request, keys or sends**, and nothing here is described to staff as available. See [`pwa-notifications-feasibility.md`](./pwa-notifications-feasibility.md) for the per-category table, the business rules that do not exist yet (forgot-to-clock-out reminder rule, task-deadline lead time, and others), what live delivery would need, and the decisions required first.

## 9. Verification

**Automated (run on the final commit; totals in 06-change-log and the PR body).** Unit/component tests: manifest, proxy matcher, platform detection, install entry and sheet (including QR and the browser prompt), connection and version notices, icons (pixel checks), notification simulation. Browser: `os-shell-checks/pwa-flow.mjs` (45 checks: public manifest and icons with the right type and no redirect, no worker, signed-out redirects, employee shortcuts, camera and clock not started by the shortcuts, installed-app hiding, offline and reconnect, Back, sheet fit at 390, 820 and 1280 px in light and dark, display session kept on `/tv`, QR decode) and `pwa-update-flow.mjs` (6 checks).

**Simulated devices (Playwright Chromium emulation, not hardware):** phone 390 px with touch, tablet 820 px, desktop 1280 px, light and dark, standalone emulated by overriding `matchMedia`. Platform-specific instruction text is verified by user-agent unit tests, not on the devices.

**Not verified (`Unverified`):** a real install and launch on Windows (Edge/Chrome), macOS (Safari Add to Dock, Chrome), iPhone and iPad (Safari Add to Home Screen, safe areas, keyboard, status bar), Android (Chrome); the icon on real home screens and masks; the OS launch splash; browser behaviour of the `Install now` prompt on real Chrome/Edge/Android; real-phone QR scan; a hosted Preview/Production run; the Back button inside an installed app window; Chat and JARVIS overlays in standalone; physical offline launch. The Preview deployment is not authenticated by Claude.

**Physical device test card** (owner or QA; tick or mark unavailable):

| Device and browser | Install steps work as written | Icon and name correct | Opens My Day; reuses or asks sign-in | Four shortcuts | Offline bar and reconnect | Safe areas, keyboard, Back | Result |
|---|---|---|---|---|---|---|---|
| Windows, Edge | | | | | | | Unverified |
| Windows, Chrome | | | | | | | Unverified |
| macOS, Safari (Add to Dock) | | | | | | | Unverified |
| macOS, Chrome | | | | | | | Unverified |
| iPhone, Safari | | | | | | | Unverified |
| iPad, Safari | | | | | | | Unverified |
| Android, Chrome | | | | | | | Unverified |

## 10. Known limits

* The 512 icon enlarges a 255 px-wide symbol about 1.33x (slight softening; disclosed in `docs/os-branding.md`).
* Hosted Preview URLs are never in the manifest, but the installed identity follows whatever address the person installed from.
* Two account menus are mounted (sidebar and drawer), so two Install entries exist in the DOM; only the visible menu's entry can be used.
* Focus after closing the sheet is not returned to the (inert) menu item; it returns to the page. Cosmetic.
