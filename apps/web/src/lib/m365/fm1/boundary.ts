import { sha256Hex } from "../hash";
import type { PermissionsView } from "../types";

// Move-safety evidence from what the app is SHOWN of permissions. A clean result is only "nothing visible is wrong / nothing visible changed", never proof (the live view is always incomplete and SharePoint
// inheritance is invisible). The OS never grants or widens anything: a difference is a stop, not something to repair.

/** sha256 of the normalised entries (kind, id, sorted roles, inherited-from) of each named item, order independent. */
export function permissionFingerprint(views: Record<string, PermissionsView>): string {
  const norm = Object.keys(views).sort().map((k) => {
    const v = views[k]!;
    const entries = v.entries.map((e) => `${e.kind}|${e.id ?? ""}|${[...e.roles].sort().join(",")}|${e.inheritedFromId ?? ""}`).sort();
    return `${k}:${v.readable ? "r" : "u"}:${entries.join(";")}`;
  });
  return sha256Hex(new TextEncoder().encode(norm.join("\n")));
}

export type Assessment = { ok: true } | { ok: false; code: "unreadable" | "boundary"; reason: string };
/** Unreadable = retryable and says nothing. A sharing link, or an entry that does not say who it is for, blocks: an unknown way in is never accepted. */
export function assessPermissions(v: PermissionsView): Assessment {
  if (!v.readable) return { ok: false, code: "unreadable", reason: "The folder permissions could not be read just now." };
  if (v.entries.some((e) => e.kind === "link")) return { ok: false, code: "boundary", reason: "A sharing link exists on this folder." };
  if (v.entries.some((e) => e.kind === "unknown")) return { ok: false, code: "boundary", reason: "A permission entry does not say who it is for." };
  return { ok: true };
}
