// Proves that a failed load, a failed navigation, a login page, an unexpected error, a missing fixture or a missing marker can NEVER make a boundary check pass. Pure cases need no stack;
// the live cases (SELFTEST_LIVE=1, needs the local stack) simulate a signed-out visit, an aborted document request and a server error through the real grab() path of module-checks.mjs.
import { judge } from "./boundary-judge.mjs";
const base = { fetchError: null, navError: null, rawStatus: 200, navStatus: 200, redirected: false, html: "<html></html>", rendered: "ceo@e2e.local Inventory", main: "Stock", finalPath: "/inventory/stock", finalSearch: "", hasShell: true };
const spec = { user: "ceo", path: "/inventory/stock", outcome: "allowed", seeAny: ["98,765.43", "98765.43"] };
const cases = [
  ["healthy allowed page with the marker", { rendered: "ceo@e2e.local 98,765.43" }, spec, "PASS"],
  ["healthy page, marker missing", {}, spec, "FAIL"],
  ["raw fetch failed", { fetchError: "ECONNREFUSED", rendered: "ceo@e2e.local 98,765.43" }, spec, "BLOCKED"],
  ["navigation failed", { navError: "net::ERR_ABORTED", rendered: "ceo@e2e.local 98,765.43" }, spec, "BLOCKED"],
  ["healthy raw GET but the browser navigation answered 500", { navStatus: 500 }, spec, "FAIL"],
  ["healthy raw GET but the browser navigation status was never recorded", { navStatus: undefined }, spec, "FAIL"],
  ["healthy raw GET, browser navigation redirected to another route", { redirected: true, finalPath: "/inventory/other" }, spec, "FAIL"],
  ["raw response 500", { rawStatus: 500, rendered: "ceo@e2e.local 98,765.43" }, spec, "FAIL"],
  ["landed on the login page", { finalPath: "/login", hasShell: false, rendered: "Sign in 98,765.43" }, spec, "FAIL"],
  ["wrong signed-in identity", { rendered: "emp@e2e.local 98,765.43" }, spec, "FAIL"],
  ["unexpected application error", { rendered: "ceo@e2e.local 98,765.43 Application error: a client-side exception" }, spec, "FAIL"],
  ["wrong final route (silent redirect)", { finalPath: "/inventory", rendered: "ceo@e2e.local 98,765.43" }, spec, "FAIL"],
  ["missing fixture id", {}, { ...spec, blocked: "fixture id missing" }, "BLOCKED"],
  ["denial: nothing leaked but no denial text (a blank or unrelated page)", { rendered: "hr1@e2e.local", main: "" }, { user: "hr1", path: "/inventory/stock", outcome: "denied", denial: /do not have access/i, absent: ["98,765.43"] }, "FAIL"],
  ["denial: failed load that happens to lack the marker", { navError: "timeout", rendered: "" }, { user: "hr1", path: "/inventory/stock", outcome: "denied", denial: /do not have access/i, absent: ["98,765.43"] }, "BLOCKED"],
  ["denial: specific denial shown, marker absent", { rendered: "hr1@e2e.local You do not have access", main: "You do not have access to Inventory" }, { user: "hr1", path: "/inventory/stock", outcome: "denied", denial: /do not have access/i, absent: ["98,765.43"] }, "PASS"],
  ["denial text shown but the value still leaks in the raw response", { rendered: "hr1@e2e.local", main: "You do not have access", html: "{\"cost\":\"98765.43\"}" }, { user: "hr1", path: "/inventory/stock", outcome: "denied", denial: /do not have access/i, absent: [["98,765.43", "98765.43"]] }, "FAIL"],
  ["denied outcome that names no denial text", { rendered: "hr1@e2e.local" }, { user: "hr1", path: "/inventory/stock", outcome: "denied", absent: ["x"] }, "FAIL"],
  ["allowed outcome that names no marker", { rendered: "ceo@e2e.local" }, { user: "ceo", path: "/inventory/stock", outcome: "allowed" }, "FAIL"],
  ["two separately required markers, only one shown", { rendered: "ceo@e2e.local Eve" }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", seeAll: ["Eve", "Leo"] }, "FAIL"],
  // scoped claims (round 4): a name elsewhere on the page proves nothing about the notice or the card
  ["notice scope: the name is in the notice", { rendered: "ceo@e2e.local Una Unrelated", notice: "Birthdays today Una Unrelated (UAE)" }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", scope: "notice", seeAll: ["Una Unrelated (UAE)"] }, "PASS"],
  ["notice scope: the name is elsewhere on the page but not in the notice", { rendered: "ceo@e2e.local Una Unrelated", notice: "Birthdays today Leo Lead" }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", scope: "notice", seeAll: ["Una Unrelated"] }, "FAIL"],
  ["notice scope: no notice rendered at all fails a positive claim", { rendered: "ceo@e2e.local Una Unrelated", notice: "" }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", scope: "notice", seeAll: ["Una Unrelated"] }, "FAIL"],
  ["notice scope: a forbidden name inside the notice fails", { rendered: "ceo@e2e.local", notice: "Birthdays today Una Unrelated Tom Gone" }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", scope: "notice", seeAll: ["Una Unrelated"], absent: ["Tom Gone"] }, "FAIL"],
  ["upcoming scope: the card is read apart from the notice", { rendered: "ceo@e2e.local", notice: "Birthdays today Tom Gone", upcoming: "Upcoming birthdays Noor Noboss" }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", scope: "upcoming", seeAll: ["Noor Noboss"], absent: ["Tom Gone"] }, "PASS"],
  ["a link inside the notice fails the no-link claim", { rendered: "ceo@e2e.local Birthdays today", noticeLinks: 1 }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", seeAll: ["Birthdays today"], noLinkIn: "x" }, "FAIL"],
  ["no link inside the notice passes the no-link claim", { rendered: "ceo@e2e.local Birthdays today", noticeLinks: 0 }, { user: "ceo", path: "/inventory/stock", outcome: "allowed", seeAll: ["Birthdays today"], noLinkIn: "x" }, "PASS"],
];
let bad = 0;
for (const [name, over, sp, want] of cases) { const got = judge({ ...base, ...over }, sp).result; const ok = got === want; if (!ok) bad++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}: judged ${got}${ok ? "" : `, expected ${want}`}`); }
console.log(`\n${cases.length - bad} of ${cases.length} simulated cases judged correctly`);
process.exit(bad ? 1 : 0);
