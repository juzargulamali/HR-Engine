#!/usr/bin/env node
// READ-ONLY one-time setup check for the leave automation (docs/leave-automation-activation.md). It reads NOTHING from the network and writes nothing: it looks at the
// environment of the shell it runs in and at apps/web/vercel.json, and prints present/missing. It never prints a value, a length or a fragment of any secret.
// Run it where the production variables are loaded (for example `vercel env pull` into a temporary shell, never committed). It cannot tell whether the scheduler has run or
// is healthy: that is observed at release. The same two server checks are shown to the owner inside the app (Review: "Needs setup").
import { readFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const present = (name) => typeof process.env[name] === "string" && process.env[name].trim().length > 0;
const rows = [
  ["CRON_SECRET (the scheduler's secret; scheduled calls are refused without it)", present("CRON_SECRET")],
  ["SUPABASE_SERVICE_ROLE_KEY (the server's data key; a run cannot read or post without it)", present("SUPABASE_SERVICE_ROLE_KEY")],
  ["NEXT_PUBLIC_SUPABASE_URL", present("NEXT_PUBLIC_SUPABASE_URL")],
];
const { crons } = JSON.parse(readFileSync(path.join(REPO_ROOT, "apps/web/vercel.json"), "utf8"));
const expected = { "/api/cron/leave-accrual": "30 2 1 * *", "/api/cron/comp-day-expiry": "20 1 * * *" };
for (const [route, schedule] of Object.entries(expected)) {
  const found = crons.find((c) => c.path === route);
  rows.push([`${route} registered in apps/web/vercel.json at "${schedule}" (UTC)`, !!found && found.schedule === schedule]);
}
let missing = 0;
for (const [label, ok] of rows) {
  console.log(`${ok ? "present " : "MISSING "} ${label}`);
  if (!ok) missing += 1;
}
console.log(missing === 0 ? "\nNothing is missing in this environment. This does not show that the scheduler has run: observe that at release." : `\n${missing} item(s) missing. Nothing was changed.`);
process.exit(missing === 0 ? 0 : 1);
