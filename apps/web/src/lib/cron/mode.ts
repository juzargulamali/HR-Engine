/**
 * The `mode` query parameter of the two automation routes (QA PR #131, D8a). Posting is the DEFAULT only when `mode` is absent altogether (the scheduler's plain call).
 * Anything that is present but is not exactly a supported value (a typo such as `prevew`, an empty `mode=`, `?mode`, wrong case, padding, `run`, a repeated parameter) is a
 * client error: the route answers 400 before it reads the switch, reads any data or posts anything. `preview` is the read-only mode, `preflight` its legacy alias.
 */
export type CronMode = { ok: true; mode: "run" | "preview" | "preflight" } | { ok: false; error: string };

export function parseCronMode(url: string): CronMode {
  const values = new URL(url).searchParams.getAll("mode");
  if (values.length === 0) return { ok: true, mode: "run" };
  if (values.length === 1 && (values[0] === "preview" || values[0] === "preflight")) return { ok: true, mode: values[0] };
  return { ok: false, error: "Unsupported mode. Use ?mode=preview (read-only; ?mode=preflight is the legacy alias) or no mode at all for the posting run. Nothing was read or posted." };
}
