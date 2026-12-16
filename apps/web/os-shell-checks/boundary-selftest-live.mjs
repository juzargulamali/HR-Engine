// Live proof that a simulated failed load can never pass a boundary check. LOCAL STACK ONLY, read-only. Uses the same judge as module-checks.mjs on REAL browser outcomes:
//   1. signed-out visit (lands on /login), 2. the document request aborted, 3. the server answering 500, 4. a healthy page that does not show the expected denial text.
// Each must be FAIL or BLOCKED for a spec that expects the specific "Payroll export is restricted" denial; the healthy control (emp on /payroll) must PASS.
import { chromium, newPage, login, BASE } from "./lib.mjs";
import { judge } from "./boundary-judge.mjs";
const spec = { user: "emp", path: "/payroll", outcome: "denied", denial: /Payroll export is restricted to HR Admin, Finance, CEO, and CTO/i, absent: ["77,777.77"] };
const grab = async (p, path) => {
  const g = { fetchError: null, navError: null, rawStatus: 0, navStatus: undefined, redirected: false, html: "", rendered: "", main: "", finalPath: "", finalSearch: "", hasShell: false };
  try { const r = await p.request.get(`${BASE}${path}`, { timeout: 30000 }); g.rawStatus = r.status(); g.html = await r.text(); } catch (e) { g.fetchError = String(e.message).slice(0, 80); }
  try { const resp = await p.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 30000 }); if (!resp) throw new Error("no response"); g.navStatus = resp.status(); g.redirected = !!resp.request().redirectedFrom(); g.rendered = await p.locator("body").innerText(); const u = new URL(p.url()); g.finalPath = u.pathname; g.finalSearch = u.search.replace(/^\?/, ""); g.hasShell = (await p.locator("#main-content").count()) > 0; g.main = g.hasShell ? await p.locator("#main-content").innerText() : g.rendered; } catch (e) { g.navError = String(e.message).slice(0, 80); }
  return g;
};
const b = await chromium.launch(); const out = []; let bad = 0;
const record = (name, want, j) => { const ok = want === "PASS" ? j.result === "PASS" : j.result !== "PASS"; if (!ok) bad++; out.push(`${ok ? "ok  " : "BAD "} ${name}: judged ${j.result}${j.fails.length ? " (" + j.fails[0].slice(0, 90) + ")" : ""}`); };
// 1 signed out
{ const p = await newPage(b, { width: 1280, height: 900 }); record("signed-out visit", "FAIL", judge(await grab(p, "/payroll"), spec)); await p.context().close(); }
// healthy session
const p = await newPage(b, { width: 1280, height: 900 }); await login(p, "emp@e2e.local");
record("healthy control (emp, /payroll)", "PASS", judge(await grab(p, "/payroll"), spec));
// 2 aborted document request
await p.route(`${BASE}/payroll`, (r) => r.abort()); record("aborted document request", "FAIL", judge(await grab(p, "/payroll"), spec)); await p.unroute(`${BASE}/payroll`);
// 3 server error
await p.route(`${BASE}/payroll`, (r) => r.fulfill({ status: 500, contentType: "text/html", body: "<html><body>Internal error</body></html>" })); record("server answers 500", "FAIL", judge(await grab(p, "/payroll"), spec)); await p.unroute(`${BASE}/payroll`);
// 3b healthy raw GET (the API request context is not routed) but the BROWSER navigation answers 500: must never pass
await p.route(`${BASE}/payroll`, (r) => (r.request().isNavigationRequest() ? r.fulfill({ status: 500, contentType: "text/html", body: "<html><body><div id=\"main-content\">Payroll export is restricted to HR Admin, Finance, CEO, and CTO.</div>emp@e2e.local</body></html>" }) : r.continue()));
record("healthy raw GET + failed browser navigation (500 that even shows the denial text)", "FAIL", judge(await grab(p, "/payroll"), spec)); await p.unroute(`${BASE}/payroll`);
// 4 healthy page, wrong expectation (denial text not on the page)
record("healthy page without the expected denial text", "FAIL", judge(await grab(p, "/leave"), { ...spec, path: "/payroll" , denial: /Payroll export is restricted/i, expectPath: "/leave" }));
await b.close(); console.log(out.join("\n")); console.log(bad ? `${bad} simulated failure(s) were NOT caught` : "all simulated failed loads were caught");
process.exit(bad ? 1 : 0);
