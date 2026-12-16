#!/usr/bin/env node
// Builds the ENGINIOUS Signature coverage register from the application source (read only).
//   node scripts/design/signature-coverage-register.mjs            writes docs/enginious-os/signature/coverage-register.{md,json}
//   node scripts/design/signature-coverage-register.mjs --check    exits 1 if the committed register is out of date (routes added or removed)
// Review statuses are NOT guessed: they come from docs/enginious-os/signature/coverage-status.json (edited by hand when a page is reviewed); anything not listed there is "not reviewed".
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = path.join(ROOT, "apps/web/src");
const APP = path.join(SRC, "app");
const OUT = path.join(ROOT, "docs/enginious-os/signature");
const STATUS_FILE = path.join(OUT, "coverage-status.json");

const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const FILES = walk(APP).filter((f) => /\/(page|layout|loading|error|not-found|template)\.tsx$|\/route\.tsx?$|\/global-error\.tsx$/.test(f) && !/\.test\./.test(f)).sort();

// ----- module groups (stage = the Phase 1B step that treats the group; "excluded" groups are protected on purpose)
const GROUPS = {
  shell: { label: "Shell, navigation, command palette, theme", stage: "S1", roles: "every signed-in person; items filtered by role (nav-groups.ts)" },
  myday: { label: "My Day", stage: "S4", roles: "every signed-in person" },
  inbox: { label: "Approvals, Alerts, AI suggestions", stage: "S4", roles: "per page; see 03-roles-access-and-approvals.md" },
  sales: { label: "Sales & CRM", stage: "S5", roles: "Sales grants per company (03 and modules/sales-*.md)" },
  projects: { label: "Projects & Tasks", stage: "S1 (Tracker pilot), S5", roles: "Projects grants, project membership, Sales link (modules/projects-*.md)" },
  operations: { label: "Operations", stage: "S5", roles: "Operations Manager and Projects grants (modules/operations.md)" },
  inventory: { label: "Inventory", stage: "S6", roles: "Inventory grants, Warehouse roles, employees (modules/inventory.md)" },
  hr: { label: "People & HR", stage: "S6", roles: "employee, Reporting Manager, HR Admin, Finance per page (modules/people-hr.md)" },
  access: { label: "People & Access, Administration, Audit, Account", stage: "S6", roles: "HR Admin, System Administrator, own account (03)" },
  finance: { label: "Finance and Budget", stage: "S6", roles: "Budget grants: Finance, view, manage access (modules budget workspace)" },
  auth: { label: "Authentication", stage: "excluded", roles: "signed-out" },
  tv: { label: "TV display", stage: "excluded", roles: "display token / its own gate (tv)" },
  preview: { label: "Internal preview (os-preview)", stage: "S7", roles: "internal preview; not a product route" },
  platform: { label: "Platform (root layout, error pages, API route handlers)", stage: "S1 / none", roles: "n/a" },
};
const SEG = {
  "": "myday", approvals: "inbox", alerts: "inbox", "ai-suggestions": "inbox", sales: "sales", projects: "projects", operations: "operations", inventory: "inventory",
  employees: "hr", leave: "hr", timesheets: "hr", attendance: "hr", "attendance-clock": "hr", reimbursements: "hr", letters: "hr", holidays: "hr", assets: "hr", "site-assignments": "hr", performance: "hr", policies: "hr", payroll: "hr", profile: "hr",
  "people-access": "access", admin: "access", "audit-log": "access", account: "access", finance: "finance",
  login: "auth", "forgot-password": "auth", "reset-password": "auth", "set-password": "auth", tv: "tv", "os-preview": "preview",
};

function route(file) {
  const rel = path.relative(APP, file).replace(/\\/g, "/");
  const dir = path.posix.dirname(rel);
  const segs = dir === "." ? [] : dir.split("/");
  const grouped = segs[0] === "(app)";
  const url = "/" + segs.filter((s) => !/^\(.*\)$/.test(s)).join("/");
  const first = segs.filter((s) => !/^\(.*\)$/.test(s))[0] ?? "";
  return { rel, url: url === "/" ? "/" : url, grouped, first };
}
const kindOf = (f) => (/\/page\.tsx$/.test(f) ? "page" : /\/layout\.tsx$/.test(f) ? "layout" : /\/route\.tsx?$/.test(f) ? "route handler" : /loading\.tsx$/.test(f) ? "loading" : /error\.tsx$/.test(f) ? "error" : /not-found/.test(f) ? "not-found" : "other");

const status = existsSync(STATUS_FILE) ? JSON.parse(readFileSync(STATUS_FILE, "utf8")) : {};
const rows = FILES.map((f) => {
  const r = route(f); const kind = kindOf(f); const text = readFileSync(f, "utf8");
  const isApi = r.rel.startsWith("api/");
  let g = isApi || kind === "route handler" ? "platform" : (SEG[r.first] ?? "platform");
  if (kind === "layout" || r.rel === "layout.tsx" || kind === "error" || /global-error/.test(f)) g = r.first && SEG[r.first] && !r.grouped ? SEG[r.first] : "platform";
  if (r.rel === "(app)/layout.tsx") g = "shell";
  const lines = text.split("\n").length;
  const redirectOnly = kind === "page" && /\bredirect\(/.test(text) && lines < 45 && !/return\s*\(\s*</.test(text);
  const nonVisual = kind === "route handler";
  const note = redirectOnly ? "redirect (heuristic: calls redirect(), no markup)" : nonVisual ? "non-visual endpoint" : g === "preview" ? "internal preview" : g === "tv" ? "intentional exclusion: /tv" : g === "auth" ? "outside the signed-in density change until separately reviewed" : "";
  const s = status[r.rel] ?? {};
  return {
    file: `apps/web/src/app/${r.rel}`, kind, url: kind === "route handler" ? r.url : r.url, module: GROUPS[g].label, groupKey: g, shell: r.grouped ? "(app) layout: OsScope + AppShell" : "root layout only", stage: s.stage ?? GROUPS[g].stage,
    roles: GROUPS[g].roles, redirect: redirectOnly, nonVisual, note: [note, s.note].filter(Boolean).join("; "),
    desktop: s.desktop ?? "not reviewed", mobile: s.mobile ?? "not reviewed", light: s.light ?? "not reviewed", dark: s.dark ?? "not reviewed", functional: s.functional ?? "not run", exceptions: s.exceptions ?? "",
  };
});

// ----- counts and reconciliation
const countOf = (k) => rows.filter((r) => r.kind === k).length;
const textPx = []; const arbPx = []; const textRem = []; const textTokens = [];
for (const f of walk(SRC).filter((f) => /\.(tsx|ts|css)$/.test(f) && !/\.test\./.test(f))) {
  // comments are not class usage: strip /* */ blocks (CSS and TS) before counting, so a sentence that quotes a class is not a "use"
  const t = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of t.matchAll(/text-\[\d+(\.\d+)?px\]/g)) textPx.push(m[0]);
  for (const m of t.matchAll(/text-\[\d+(\.\d+)?rem\]/g)) textRem.push(m[0]);
  for (const m of t.matchAll(/text-os-(?:fine|ui-sm|ui|body|display)(?![\w-])/g)) textTokens.push(m[0]);
  for (const m of t.matchAll(/(?<![\w-])(?:[a-z-]+:)*[a-z-]+-\[-?\d+(\.\d+)?px\]/g)) arbPx.push(m[0]);
}
const pages = rows.filter((r) => r.kind === "page");
const byGroup = Object.entries(GROUPS).map(([k, v]) => ({ key: k, label: v.label, stage: v.stage, pages: pages.filter((r) => r.groupKey === k).length, other: rows.filter((r) => r.groupKey === k && r.kind !== "page").length }));
const summary = {
  generatedFrom: "apps/web/src/app (read only)", pages: countOf("page"), layouts: countOf("layout"), routeHandlers: countOf("route handler"), loading: countOf("loading"), errorFiles: countOf("error") + rows.filter((r) => /global-error/.test(r.file)).length,
  redirectPages: pages.filter((r) => r.redirect).length, authPages: pages.filter((r) => r.groupKey === "auth").length, previewPages: pages.filter((r) => r.groupKey === "preview").length, tvPages: pages.filter((r) => r.groupKey === "tv").length,
  productPagesSignedIn: pages.filter((r) => !["auth", "tv", "preview"].includes(r.groupKey)).length,
  moduleGroups: Object.keys(GROUPS).length, textPxClasses: textPx.length, textRemClasses: textRem.length, textTokenClasses: textTokens.length, textPxDistinct: Object.fromEntries([...textPx.reduce((m, c) => m.set(c, (m.get(c) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 8)), arbitraryPxClasses: arbPx.length,
};

const outJson = JSON.stringify({ summary, byGroup, rows }, null, 1) + "\n";
const md = [];
md.push("# ENGINIOUS Signature: coverage register", "", "Generated by `scripts/design/signature-coverage-register.mjs` from the application source (do not edit this file; edit `coverage-status.json` for review statuses, then regenerate). A status that is not in that file reads \"not reviewed\": nothing here is assumed.", "");
md.push("## Reconciliation of the counts in the Phase 1B plan", "", "| Item | Plan said | Counted in source | Note |", "|---|---|---|---|");
md.push(`| Pages (\`page.tsx\`) | 127 | ${summary.pages} | ${summary.productPagesSignedIn} signed-in product pages + ${summary.authPages} authentication + ${summary.tvPages} TV + ${summary.previewPages} os-preview |`);
md.push(`| Layouts | 10 | ${summary.layouts} | root layout, (app) layout and module layouts |`);
md.push(`| Route handlers (\`route.ts\`) | 20 | ${summary.routeHandlers} | 20 \`route.ts\` (the plan's 20) plus ${summary.routeHandlers - 20} \`route.tsx\` PDF endpoints; non-visual, no design work |`);
md.push(`| Authentication pages | 4 and 6 (two figures in the plan) | ${summary.authPages} | login, forgot-password, reset-password, set-password. The plan's 6 also counted \`account/security\` and \`profile\`, which are signed-in pages. |`);
md.push(`| Module groups | 14 | ${summary.moduleGroups} | the plan's 14 counted Chat and JARVIS (floating panels, no route) and not os-preview or Platform; they are treated in S1 as floating controls. |`);
md.push(`| literal \`text-[Npx]\` and \`text-[Nrem]\` classes | 533 (S1 inventory at \`5cec0faa\`: 530 px + 3 rem, git grep of non-test .ts/.tsx) | ${summary.textPxClasses} px + ${summary.textRemClasses} rem | S3 removed 520 px and 2 rem literal matches (530 to ${summary.textPxClasses}, 3 to ${summary.textRemClasses}). The earlier plan figure of 529 and the S1 scanner's 531 were counts at other points (a raw grep at \`28a121c\`, and a scan that also matched a quoted class name inside a CSS comment). This scanner ignores comments. The ${summary.textTokenClasses} is a count of semantic-token USES in the tree today (text-os-fine, -ui-sm, -ui, -body, -display; test files excluded), not a number of conversions: it also counts tokens written fresh in S4 to S7 code and every repeat of the same class, so it is not comparable with the 522 removed literals. The remaining literals are the justified exceptions listed in modules/signature-design.md section 10 (S3). All arbitrary-pixel classes of any property: ${summary.arbitraryPxClasses}. |`);
md.push(`| Redirect-only pages (heuristic) | not counted | ${summary.redirectPages} | |`, "");
md.push("## By module group", "", "| Group | Stage | Pages | Other files (layouts, loading, error, route handlers) |", "|---|---|---|---|");
for (const g of byGroup) md.push(`| ${g.label} | ${g.stage} | ${g.pages} | ${g.other} |`);
md.push("", "## Every file", "", "Columns: address, file, kind, module group, shell, stage, applicable roles, then review statuses (desktop, mobile, light, dark, functional regression) and outstanding exceptions.", "", "| Address | File | Kind | Module | Shell | Stage | Roles | Desktop | Mobile | Light | Dark | Functional | Exceptions / notes |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) md.push(`| \`${r.url}\` | \`${r.file.replace("apps/web/src/app/", "")}\` | ${r.kind} | ${r.module} | ${r.shell} | ${r.stage} | ${r.roles} | ${r.desktop} | ${r.mobile} | ${r.light} | ${r.dark} | ${r.functional} | ${[r.exceptions, r.note].filter(Boolean).join("; ")} |`);
md.push("");
const outMd = md.join("\n");

if (process.argv.includes("--check")) {
  const same = existsSync(path.join(OUT, "coverage-register.json")) && readFileSync(path.join(OUT, "coverage-register.json"), "utf8") === outJson;
  if (!same) { console.error("coverage register is out of date: run node scripts/design/signature-coverage-register.mjs"); process.exit(1); }
  console.log("coverage register is up to date"); process.exit(0);
}
writeFileSync(path.join(OUT, "coverage-register.json"), outJson);
writeFileSync(path.join(OUT, "coverage-register.md"), outMd);
if (!existsSync(STATUS_FILE)) writeFileSync(STATUS_FILE, "{}\n");
console.log(JSON.stringify(summary));
