# Installable app (PWA): Enginious OS on a desktop or phone (Stage 6A, Session A)

**Status.** Draft PR [#137](https://github.com/juzargulamali/HR-Engine/pull/137) from `claude/stage-6a-pwa`, first built on `main` `5fc5fa3e54ddf8d0d70cc770f697956ea0b38bf3` (the merge of #134); **corrected once after independent QA and now includes `main` at `c9db55e7ff1cc5c98855c78dc51311d9a8e233d1` (the merge of #132)**. Not merged. Four facts kept apart: merged: no; required CI on the exact head: recorded in the PR body; hosted database: not applicable (no migration, no SQL); Production: not deployed, not verified. Everything here was verified locally on a production build (`next build` + `next start`, local stack, fictional accounts) with **simulated** devices (Playwright Chromium emulation). **No physical Windows, macOS, iPhone, iPad or Android device was used: those are `Unverified` (section 9).** Staff distribution (QR, announcement) and the permanent-address cutover are **pending the owner** (section 7).

Sources: `apps/web/src/app/manifest.ts`, `apps/web/src/lib/pwa/{config,platform}.ts`, `apps/web/src/components/pwa/{install-sheet,connection-status}.tsx`, `apps/web/src/components/nav/user-menu.tsx`, `apps/web/src/app/(app)/layout.tsx`, `apps/web/src/app/layout.tsx`, `apps/web/src/proxy.ts`, `scripts/brand/build-os-app-icons.mjs`, `apps/web/public/pwa/`, `apps/web/src/app/api/session/route.ts`, `apps/web/src/components/pwa/session-guard.tsx`, `apps/web/src/lib/pwa/{write-tracker,install-prompt}.ts`, `apps/web/src/app/loading.tsx`, `apps/web/src/app/(app)/error.tsx`, `apps/web/os-shell-checks/pwa-{flow,workflow-flow,resume-flow,interrupt-flow,update-flow}.mjs`.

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
* **Phone QR.** Drawn only when `NEXT_PUBLIC_STAFF_INSTALL_URL` holds a plain `https://host/` address (`approvedStaffInstallUrl`: no credentials, path, query or hash; http refused). It is **unset**, so staff see no QR until the owner approves the permanent address and sets it. It is never derived from the host header, current page or a Preview URL, carries no session, and is not the attendance QR. The camera is not involved (scanning is done by the phone's own camera app). Drawn in the browser with the existing `qrcode` package. Proof: the rendered sheet's own `<img>` is decoded with `jsqr` in `components/pwa/pwa.test.tsx` and returns exactly the local test address (the staff address stays unset in every build here, so no code is drawn in the browser runs); `pwa-flow.mjs` also decodes the generator output.

## 6. Reliability

### 6a. Coming back to a private screen (resume, sign-out, account change) (`components/pwa/session-guard.tsx`, `app/api/session/route.ts`)

An installed or backgrounded app can resume on a page that was loaded for someone else, or after the person's access ended. `SessionGuard` (mounted once in `(app)/layout.tsx` with the signed-in user's id) covers the page and asks the server before anything private is shown again.

* **When it asks (events only, no timers, no polling):** `pageshow` with `persisted` (a page restored by Back or the browser's page cache) always; `visibilitychange` to visible after an absence of at least 60 s (or an absence it cannot measure); `online` after a loss of connection. After 5 minutes away it also calls `router.refresh()` so the visible data is current. A quick switch away and back asks nothing and shows no cover. Nothing is reloaded unconditionally.
* **How it asks:** `GET /api/session` (existing authenticated server check `getCurrentSession()`, behind the proxy, `no-store`). Answers: signed in (returns only the user id), 401 signed out, 503 `unavailable` (a read failure, never "no access"). The proxy turns an expired, revoked, banned or signed-out session into a redirect to `/login`, which the guard treats as "ended". A display (TV) session gets 403, never a person's data.
* **What the person sees:** while checking, the page content is hidden (`html[data-session-cover]`, a visibility rule in `globals.css`) behind a plain cover. Ended: they are sent to `/login?next=…`. A different account: sent to My Day. A temporary failure or no connection: the cover says it could not check, offers **Try again**, and keeps the page hidden; it never says "no access". A valid person's page is not reloaded, so typed text survives a quick return.
* **Access after the check** is still the screen's own server check: a lost project, CRM or other grant shows that screen's normal refusal (verified on `/sales/follow-ups`).
* `ConnectionStatus` (below) reads only the public build revision and has no credentials; it is separate from this guard.
* Verified locally (`pwa-resume-flow.mjs`, 14 checks, simulated): sign-out then Back (browser page cache on and off), session revoked while suspended, deactivation, account switch, lost CRM grant, temporary 503, offline restore, valid session keeps its typed text. **Before the fix the revoked-session, deactivation and account-switch cases left the previous user's page visible** (3 failures, reproduced first); Back after sign-out already redirected.

### 6b. Interrupted work (`lib/pwa/write-tracker.ts`, `connection-status.tsx`, the action screens)

* **No offline queue and no automatic resend.** A change is sent once, when the person presses the button.
* `installWriteTracker()` wraps `window.fetch`. A write (any non-GET) that fails with the browser offline at the start is **certainly not sent**; a write that fails after it was sent is **uncertain** (the server may have saved it and the answer was lost). Uncertain writes put the app in a "held" state: the Clock, Approve/Reject and private-upload buttons are disabled until the server has been read again.
* The offline bar makes no absolute claim: "You are offline. You can read what is on this page, but changes cannot be saved until you reconnect. A save you try now will not go through." (after an uncertain loss: "…the last change may or may not have been saved").
* **On reconnect with a held write** the app probes the public `/api/release-capability`, then `router.refresh()`es the page from the server and shows "reconcile" and then "reconciled" notices (Dismiss, Check again). Only then is the screen enabled; the person sees the real state (for example Clock Out already showing) and decides. The upload hook says "It may already have been added to the project's files: look there before uploading it again" when the loss happened while the file was being checked.
* Verified locally (`pwa-interrupt-flow.mjs`, 17 checks, simulated by blocking the network around a real save): offline before clock-in (nothing reached the server); committed clock-in with the answer lost (one request, uncertain message, page shows Clock Out after reconciling); lost before commit then the person's own retry works once; one approval committed with the answer lost (decided once, no second approve). Unit tests cover the tracker and the upload hook. A **pre-fix browser run of these was not executed**; the gap (no try/catch in the actions and an absolute banner) was established by reading the code.

### 6c. Connection and version

* **Offline / lost connection:** the bar above, from `navigator.onLine` events; clears on reconnect. Nothing is queued.
* **New version.** One request to the existing public `/api/release-capability` (returns only the commit id) on **return to the foreground**, at most once per 30 minutes, never on a timer. If the server's build differs from the build the page was loaded with, a bar "A new version of Enginious OS is ready. Refresh when you are ready" appears. It **never reloads by itself**. Builds that do not report a revision (local without `VERCEL_GIT_COMMIT_SHA`) show nothing. A hidden `data-testid="build-marker"` carries the loaded build so a check can tell A from B.
* **Stale script after an update:** a chunk-load failure (an old page asking for a script the new build removed) shows the same "new version" notice, and the segment error screen (`(app)/error.tsx`) shows "A new version of Enginious OS is ready" with a **Refresh** button instead of a generic fault. Other errors keep their normal screen.
* **Slow first start:** `app/loading.tsx` is a short branded loading state (the lockup on the navy background, no timer, no artificial delay). It appears only while the first server answer is slow, does not replay when moving between screens, and the requested deep link is what opens.
* Verified A to B (`pwa-update-flow.mjs`, 16 checks; server restarted with a different `VERCEL_GIT_COMMIT_SHA` on the same address): real editable field (`#phone`) keeps its typed text, same document and URL, no navigation, notice only on return; Refresh loads build B (marker) and keeps the session; a normal relaunch is B; stale assets blocked then recovered through the notice; the loading state shows on a slow start (data service paused locally), a fast start is not delayed (411 ms to My Day).

## 7. Distribution and domain cutover (PENDING: owner)

Use the current address for internal testing only. **Do not announce, QR-promote or ask staff to install until the owner confirms the permanent address.** Installed apps are tied to their origin: moving the address means staff install again. Cutover check (owner, after the address is final): sign-in and recovery links land on the new address; launch opens My Day; the four shortcuts open the right screens; the manifest and icons load before sign-in on the new address; set `NEXT_PUBLIC_STAFF_INSTALL_URL` to the final `https://` address and redeploy; scan the QR on a phone; run the device card (section 9) on the new address. Nothing in this PR changes domains, DNS, Supabase or deployment configuration.

## 8. Notifications (simulation only)

Seven categories are modelled in `apps/web/src/lib/notifications-sim/` (harness, rules, tests) with synthetic events and a local test double; **no real permission request, keys or sends**, and nothing here is described to staff as available. See [`pwa-notifications-feasibility.md`](./pwa-notifications-feasibility.md) for the per-category table, the business rules that do not exist yet (forgot-to-clock-out reminder rule, task-deadline lead time, and others), what live delivery would need, and the decisions required first.

## 9. Verification

**Automated (run on the final commit; totals in 06-change-log and the PR body).** Unit/component tests: manifest, proxy matcher, platform detection, install entry and sheet (QR decode of the rendered image, the shared install prompt, focus return), connection and version notices, session guard, write tracker, interrupted upload, loading and outdated-build screens, icons (pixel checks), notification simulation. Browser (local stack, production build, `os-shell-checks/`): `pwa-flow.mjs` (43: public manifest and icons, no worker, signed-out redirects, employee shortcuts show their screens, installed-app hiding, offline and reconnect, Back, sheet fit, display session ends exactly on `/tv`); **`pwa-workflow-flow.mjs` (44)**: shortcut content for an employee, an eligible approver, a restricted user and a display session; the same employee's `attendance_sessions` and `attendance_segments` compared before and after the shortcut opens (unchanged), no camera request and no write request from any shortcut; a real clock in and out, one approval, a task, camera denial then a typed code on the scan screen; install sheet fit at 320 px, tablet landscape and portrait, keyboard focus returned to the visible account button, simulated standalone Back, a spent install prompt not offered by the second menu after resizing, the Chat launcher not covered by the offline bar; `pwa-resume-flow.mjs` (14), `pwa-interrupt-flow.mjs` (17), `pwa-update-flow.mjs` (16). An authorised file upload is covered by the existing `project-tracker-2a2b-flow.mjs` (35). The JARVIS launcher is pilot-gated and not shown to the fictional accounts in the seed: **not tested** (recorded as unavailable, not as passed).

**Simulated devices (Playwright Chromium emulation, not hardware):** phone 390 px with touch, tablet 820 px, desktop 1280 px, light and dark, standalone emulated by overriding `matchMedia`. Platform-specific instruction text is verified by user-agent unit tests, not on the devices.

**Found and fixed during this pass (local, simulated):** the browser's install prompt was only listened for after the account menu was first opened, so an early prompt was missed (now listened for when the signed-in shell loads; unit test). **Found, not fixed (outside this change):** at a 320 px width the page header's right-hand cluster is 25 px wider than the screen (horizontal scroll on every signed-in page); the install sheet itself fits. **Not verified (`Unverified`):** a real install and launch on Windows (Edge/Chrome), macOS (Safari Add to Dock, Chrome), iPhone and iPad (Safari Add to Home Screen, safe areas, keyboard, status bar), Android (Chrome); the icon on real home screens and masks; the OS launch splash; browser behaviour of the `Install now` prompt on real Chrome/Edge/Android; real-phone QR scan; a hosted Preview/Production run; the Back button inside an installed app window; Chat and JARVIS overlays in standalone; physical offline launch. The Preview deployment is not authenticated by Claude.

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
* After closing the sheet, keyboard focus returns to the visible account button of the menu that opened it (the menu item itself is inside a closed, inert menu).
* The 60 s and 5 min thresholds of the resume check are judgement values, not a company policy; an unmeasurable absence is treated as long. Offline reading of an already-loaded private page is allowed (the cover only blocks it after a long absence or a restored page).
