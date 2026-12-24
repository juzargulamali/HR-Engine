import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256Hex } from "../hash";
import { Fm1DbError, createFm1Store, type Fm1Store, type TransferKind } from "./store";
import { workspaceRoute, actorOf, type EnvFactory } from "./actionsCore";

// Direct-transfer evidence (QA2). A browser upload goes straight to Microsoft; the app never sees the bytes. Before the signed upload address is issued the server records that a transfer STARTED (the database
// takes the job folder's lock, so a start during a move is refused and a started transfer blocks completion and return from any window). Finishing or cancelling closes it; a lost reply or an abandoned
// tab simply expires. Only a short opaque key, the kind and the record are stored: never the upload address, never a file name, never bytes.
export type TransferScope = { scopeKind: "enquiry" | "project"; scopeId: string; workspaceId: string };
export type TransferTicket = { id: string | null };
const MOVING = "This job folder is being moved. Start the upload again when the move has finished. Nothing was uploaded.";
const UNTRACKED = "The upload could not be registered just now, so it was not started. Nothing was uploaded. Try again.";

/** Stable per attempt, derived from values the signed attempt already carries, so finish/cancel find the same transfer without storing anything extra. No address, name or content. */
export const transferKey = (actorId: string, recordKey: string, name: string, sizeBytes: number, startedAtMs: number): string =>
  `u${sha256Hex(new TextEncoder().encode(["fm1-transfer-v1", actorId, recordKey, name, String(sizeBytes), String(startedAtMs)].join("\n"))).slice(0, 40)}`;

const storeFor = async (client: SupabaseClient, f: EnvFactory): Promise<Fm1Store> => { const actor = await actorOf(client); return f.fm ? f.fm(client, actor) : createFm1Store({ db: client, admin: (await import("../context")).adminClient(), actorId: actor }); };

/**
 * BEFORE any signed upload address is issued. `ok:false` = do not start (moving, or the tracking could not be written: fail closed, never an untracked upload for a job folder). A workspace that is positively
 * not a job folder (legacy: an established pre-92 schema or the database's own "legacy") is not tracked and proceeds exactly as before. QA3: once a job folder is identified (or the state is uncertain), a missing or failing transfer function is NEVER an untracked upload. An FM1-off company answers `tracked:false` and proceeds.
 */
export async function beginTransfer(client: SupabaseClient, s: TransferScope, itemKind: TransferKind, key: string, expiresAt: string | null, f: EnvFactory = {}): Promise<{ ok: true; ticket: TransferTicket } | { ok: false; message: string }> {
  const route = await workspaceRoute(client, s.workspaceId);
  if (route.kind === "legacy") return { ok: true, ticket: { id: null } };
  if (route.kind === "unavailable") return { ok: false, message: route.message };
  try {
    const t = await (await storeFor(client, f)).transferStart(s.scopeKind, s.scopeId, itemKind, null, key, expiresAt);
    return { ok: true, ticket: { id: t.tracked ? t.id : null } };
  } catch (e) {
    if (e instanceof Fm1DbError && /being moved/i.test(e.message)) return { ok: false, message: MOVING };
    return { ok: false, message: UNTRACKED };
  }
}

/**
 * QA3: AFTER Microsoft issued the upload session: report the session's OWN expiry so the reservation (made before the session existed, with no expiry) becomes authoritative. An expiry that is missing or not a date
 * is passed as null: the transfer stays unresolved and keeps counting as open work until it is finished or cancelled; it is never ended by the reservation timer alone. Best effort: a failure here leaves the
 * transfer unresolved, which is the safe side. The upload address is never passed.
 */
export async function trackTransfer(client: SupabaseClient, ticket: TransferTicket, expiresAt: string | null | undefined, f: EnvFactory = {}): Promise<void> {
  if (!ticket.id) return;
  const ms = expiresAt ? Date.parse(expiresAt) : NaN;
  try { await (await storeFor(client, f)).transferTrack(ticket.id, Number.isFinite(ms) ? new Date(ms).toISOString() : null); } catch { /* unresolved: keeps counting */ }
}

/** The upload completed (recorded) or was abandoned. A repeat start with the same key is the idempotent lookup of the transfer id; a failure here is swallowed (the transfer then expires and says so). */
export async function closeTransfer(client: SupabaseClient, s: TransferScope, itemKind: TransferKind, key: string, how: "finish" | "cancel", reason = "abandoned", f: EnvFactory = {}): Promise<void> {
  try {
    if ((await workspaceRoute(client, s.workspaceId)).kind !== "fm1") return;
    const fm = await storeFor(client, f);
    const t = await fm.transferStart(s.scopeKind, s.scopeId, itemKind, null, key, null);     // reused:true for an existing attempt (no new row); the id is all that is needed
    if (!t.tracked || !t.id) return;
    if (how === "finish") await fm.transferFinish(t.id); else await fm.transferCancel(t.id, reason);
  } catch { /* the transfer expires; the open-work check then shows it as an expired transfer */ }
}
