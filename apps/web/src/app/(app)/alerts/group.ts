import type { QueueItem } from "@/lib/hr/queue";
import type { Incident } from "./incident";

/**
 * Warnings raised about one working period, in the same state, become one row: the first carries the others' names and marks them as seen
 * with it. Different periods, states and decisions stay separate.
 */
export function groupIncidents(items: readonly QueueItem[], incidents: ReadonlyMap<string, Incident>) {
  const first = new Map<string, QueueItem>();
  const hidden = new Set<string>();
  const together = new Map<string, QueueItem>();
  for (const i of items) {
    const incident = i.kind === "recovery_alert" ? incidents.get(i.sourceId) : undefined;
    if (!incident) continue;
    const key = `${incident.period_id}:${i.state}`;
    const head = first.get(key);
    if (!head) { first.set(key, i); continue; }
    const row = together.get(head.key) ?? head;
    together.set(head.key, { ...row, issue: `${row.issue.replace(" (recovery work)", "")} and ${i.issue.charAt(0).toLowerCase()}${i.issue.slice(1)}`, alsoIds: [...(row.alsoIds ?? []), i.sourceId] });
    hidden.add(i.key);
  }
  return { hidden, together };
}
