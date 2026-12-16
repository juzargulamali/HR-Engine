// Pure judgement of one boundary check: no network, so it can be proved against simulated failures (boundary-selftest.mjs).
// A check passes only when EVERYTHING it claims is shown: both responses arrived and were healthy, the signed-in person is the persona asked for, the final route (and any query that matters) is the expected one or a documented
// redirect, no unexpected error state is on the page, and then the outcome itself is proved by a positive marker: an allowed page shows its required markers; a denied, safe-empty or failed-read page shows its SPECIFIC denial text
// in the main region (not the sidebar) AND none of the restricted values appear in the rendered text or the raw response. The absence of a marker alone is never a pass.
export const UNEXPECTED = /Application error|Something went wrong|Internal Server Error|Unhandled Runtime Error|NEXT_REDIRECT|digest:/i;
// What a denial, a safe empty state or a failed read may look like (each check names the kind it expects).
export const DENIAL = {
  noAccess: /do not have (?:access|permission)|don.t have (?:access|permission)|not allowed to (?:see|view|open)|restricted to|No .{0,40} access|is not available to you|only .{0,60} can (?:see|open|use)/i,
  notFound: /not found|couldn.t find|could not be found|doesn.t exist|does not point to/i,
  couldNotLoad: /could not load|couldn.t load|could not be loaded/i,
};
const arr = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const present = (text, list) => arr(list).filter((s) => (s instanceof RegExp ? s.test(text) : text.includes(s)));

/** g: { fetchError, navError, rawStatus, html, rendered, main, finalPath, finalSearch, hasShell } ; spec: see header and boundary-selftest.mjs for every field. */
export function judge(g, spec) {
  const fails = []; let blocked = false;
  const block = (m) => { blocked = true; fails.push(`BLOCKED: ${m}`); };
  if (spec.blocked) block(spec.blocked);                                   // a fixture the check needs is missing: never a pass
  if (g.fetchError) block(`the raw request failed (${g.fetchError})`);
  if (g.navError) block(`the page did not load (${g.navError})`);
  if (blocked) return { result: "BLOCKED", fails };
  const okStatus = spec.expectStatus ?? [200];
  if (!okStatus.includes(g.rawStatus)) fails.push(`raw response status ${g.rawStatus}, expected ${okStatus.join("/")}`);
  // The BROWSER navigation must be healthy too (a healthy raw GET plus a failed browser navigation can never pass): its own status, and no redirect that the spec did not expect.
  if (g.navStatus === undefined || g.navStatus === null) fails.push("the browser navigation status was not recorded");
  else if (!okStatus.includes(g.navStatus)) fails.push(`browser navigation status ${g.navStatus}, expected ${okStatus.join("/")}`);
  if (g.redirected && !spec.allowRedirect && !spec.expectLogin) fails.push(`the browser navigation was redirected (final route ${g.finalPath}); the spec expects the requested route`);
  if (/^\/login\b/.test(g.finalPath ?? "") && !spec.expectLogin) fails.push(`ended on the sign-in page (${g.finalPath}): the person was not signed in`);
  const wantPath = spec.expectPath ?? spec.path.split("?")[0];
  const pathOk = wantPath instanceof RegExp ? wantPath.test(g.finalPath) : g.finalPath === wantPath;
  if (!pathOk) fails.push(`final route ${g.finalPath}, expected ${wantPath}`);
  for (const [k, v] of Object.entries(spec.query ?? {})) if (new URLSearchParams(g.finalSearch ?? "").get(k) !== v) fails.push(`query ${k}=${v} not kept (final ?${g.finalSearch ?? ""})`);
  if (!spec.expectLogin) {
    if (!g.hasShell) fails.push("the signed-in app shell is missing");
    if (spec.user && !g.rendered.includes(`${spec.user}@e2e.local`)) fails.push(`the page does not show the signed-in identity ${spec.user}@e2e.local`);
  }
  // spec.scope "notice" | "upcoming": the claim is about the Birthdays today notice itself, so see / count / absent read only its text (an empty string when the notice is absent).
  if (spec.scope === "notice" || spec.scope === "upcoming") { const t = spec.scope === "notice" ? g.notice : g.upcoming; g = { ...g, rendered: t ?? "", html: t ?? "", main: t ?? "" }; }
  if (spec.noLinkIn && (g.noticeLinks ?? -1) !== 0) fails.push(`the notice contains ${g.noticeLinks} link(s) or control(s); it must contain none`);
  const bad = present(g.rendered, [UNEXPECTED]); if (bad.length && !spec.allowUnexpected) fails.push(`unexpected error state on the page: "${bad[0]}"`);
  // the claim itself
  const outcome = spec.outcome ?? "allowed";
  if (outcome === "allowed") {
    const any = arr(spec.seeAny); const all = arr(spec.seeAll);
    if (!any.length && !all.length && !arr(spec.seeRaw).length) fails.push("an allowed outcome must name what is shown (seeAny / seeAll)");
    if (any.length && !present(g.rendered, any).length) fails.push(`none of the authorised alternatives rendered (${any.slice(0, 3).join(" | ")}...)`);
    for (const m of all) if (!present(g.rendered, [m]).length) fails.push(`required marker not rendered: ${m}`);
    for (const [m, n] of Object.entries(spec.count ?? {})) { const c = g.main ? g.main.split(m).length - 1 : 0; if (c !== n) fails.push(`"${m}" appears ${c} time(s) in the main region, expected exactly ${n}`); }
    for (const m of arr(spec.seeRaw)) if (!present(g.html ?? "", [m]).length) fails.push(`required marker not in the response (form field values are not rendered text): ${m}`);
  } else {
    if (!spec.denial) fails.push(`a ${outcome} outcome must name the specific denial text expected (spec.denial)`);
    else if (!spec.denial.test(g.main ?? "")) fails.push(`the main region does not show the expected ${outcome} text ${spec.denial} (it shows: "${(g.main ?? "").replace(/\s+/g, " ").slice(0, 120)}")`);
    if (spec.requireSafeEmpty && !spec.requireSafeEmpty.test(g.main ?? "")) fails.push(`the safe empty state ${spec.requireSafeEmpty} is not shown`);
  }
  for (const a of arr(spec.absent)) { const lst = Array.isArray(a) ? a : [a]; const r = present(g.rendered, lst), h = present(g.html ?? "", lst); if (r.length) fails.push(`LEAK in rendered text: ${r[0]}`); if (h.length) fails.push(`LEAK in raw response: ${h[0]}`); }
  if (spec.notSays && spec.notSays.test(g.main ?? "")) fails.push(`page says ${spec.notSays}`);
  return { result: fails.length ? "FAIL" : "PASS", fails };
}
