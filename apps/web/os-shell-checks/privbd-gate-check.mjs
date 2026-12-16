// Stage C gate check (read-only HTTP; no login, no data). Usage: node privbd-gate-check.mjs <url> [<url> ...]
// List EVERY deployment that could still serve staff: the Production alias(es), each retained Preview, and every deployment kept as a rollback target (Vercel: Deployments, and the Instant
// Rollback list). For each URL it asks /api/release-capability. A build that answers privateFieldReader=true and birthDateCompareAndSet=true is compatible with Stage C. Anything else
// (404 = an older build, a wrong answer, an unreachable host) is STALE and the gate stays CLOSED (exit 1). It can only check the URLs you give it: completeness of the list is the owner's step.
const urls = process.argv.slice(2);
if (urls.length === 0) { console.error("usage: node privbd-gate-check.mjs <url> [<url> ...]"); process.exit(2); }
let closed = 0;
for (const u of urls) {
  const base = u.replace(/\/+$/, "");
  let verdict = "";
  try {
    const r = await fetch(`${base}/api/release-capability`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
    const ct = r.headers.get("content-type") ?? "";
    const j = r.status === 200 && ct.includes("json") ? await r.json() : null;
    if (j && j.privateFieldReader === true && j.birthDateCompareAndSet === true) verdict = `COMPATIBLE (commit ${j.commit ?? "not reported"})`;
    else verdict = `STALE or unknown (HTTP ${r.status}${j ? ", flags missing" : ""})`;
  } catch (e) { verdict = `UNREACHABLE (${e.name})`; }
  if (!verdict.startsWith("COMPATIBLE")) closed++;
  console.log(`${verdict.startsWith("COMPATIBLE") ? "OK  " : "HOLD"}  ${base}  ${verdict}`);
}
console.log(closed === 0 ? "GATE CHECK (deployments): every listed deployment is compatible. This is one condition; see birthdays-today.md section 5." : `GATE CLOSED: ${closed} listed deployment(s) are not proven compatible. Do not install Stage C.`);
process.exit(closed === 0 ? 0 : 1);
