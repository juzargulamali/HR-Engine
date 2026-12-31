/**
 * The one place a database or service message is turned into words for an employee. A sentence our own functions wrote for people is kept; anything that
 * carries technical detail (SQL, column or status names, ids, stack or network text) is replaced. Nothing here ever claims success, and where the outcome is
 * not known it says so and asks the person to check before sending again.
 */
export const UNCONFIRMED = "We couldn’t confirm that it was saved. Reload and check before trying again.";
export const NOT_ALLOWED = "You don’t have permission to do that.";
export const FALLBACK = "That couldn’t be completed. Reload and check before trying again.";

/** Messages the database has used for a long time, in the words the screen should use. Matched whole or from the start, never by a loose substring. */
const KNOWN: [RegExp, string][] = [
  [/^You are already clocked in\. Clock out first\.?$/, "You’re already clocked in."],
  [/^You are not currently clocked in\.?$/, "You’re not clocked in."],
  [/^No open work segment found for your current session\.?$/, "Your open shift couldn’t be read. Reload, then check My Day."],
  [/^No open work segment found for this session\.?$/, "This shift has no open part to close. Reload to see where it stands."],
  [/^This request can no longer be cancelled \(status: [a-z_]+\)\.?$/, "This request can no longer be cancelled. Reload to see where it stands."],
  [/^This claim is no longer a draft \(status: [a-z_]+\)/, "This claim is no longer a draft. Reload to see where it stands."],
];

const NETWORK = /fetch failed|failed to fetch|networkerror|econn[a-z]+|etimedout|socket hang up|TimeoutError|AbortError|aborted due to timeout|signal timed out|upstream|502 bad gateway|503 service/i;
const TECHNICAL = /violates|constraint|\brelation\b|\bcolumn\b|schema cache|syntax error|invalid input|pg_|PGRST|\bJSON\b|undefined|null value|TypeError|ReferenceError|duplicate key|row-level|permission denied|[a-z]+_[a-z]+|[0-9a-f]{8}-[0-9a-f]{4}-|[{}<>]|\bat \S+\.[tj]sx?:\d/i;

export function plainMessage(message: string | null | undefined, fallback: string = FALLBACK): string {
  const text = (message ?? "").trim();
  if (!text) return fallback;
  const known = KNOWN.find(([pattern]) => pattern.test(text));
  if (known) return known[1];
  if (NETWORK.test(text)) return UNCONFIRMED;
  if (/permission denied|row-level security/i.test(text)) return NOT_ALLOWED;
  if (/duplicate key/i.test(text)) return "That already exists. Nothing was added twice.";
  // A sentence written for people has words and spaces and none of the technical marks.
  if (TECHNICAL.test(text) || !text.includes(" ")) return fallback;
  return text;
}
