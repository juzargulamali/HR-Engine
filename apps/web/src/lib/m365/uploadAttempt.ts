import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readJarvisConfig } from "@/lib/jarvis/config";

// A server-issued UPLOAD ATTEMPT (Round 3, finding 1). A completion receipt (item id + content tag) says WHAT finished; it cannot say WHO started it or WHERE it was meant to go, because the browser supplies it.
// The start action therefore issues a stateless signed token (no table, no SQL): HMAC-SHA256, keyed with a key derived from the app's existing server-only root secret (JARVIS_CONFIRMATION_SECRET, the same
// derivation style the JARVIS tokens use, with its own label so a JARVIS token is never valid here and the reverse). The token binds: the signed-in person, the record (task+language or enquiry), the library,
// the exact destination folder, the exact file name and size, the start time and an expiry. Register rebuilds every one of those from the SERVER's own view (the session user, the folder it finds,
// the file name and size being registered) and compares; a token for another person, folder, record, name or size, an altered or expired token, or no token at all proves nothing.
// With no secret configured (production without JARVIS_CONFIRMATION_SECRET) no token is issued and register never auto-records: the person selects the file explicitly. NOT a server action file.
const LABEL = "M365-UPLOAD-ATTEMPT-KEY-V1";
const TTL_MS = 48 * 60 * 60 * 1000;
export type AttemptBinding = { actorId: string; recordKey: string; driveId: string; folderId: string; name: string; sizeBytes: number };
const keyOf = (): Buffer | null => { const s = readJarvisConfig().confirmationSecret; return s ? createHmac("sha256", s).update(LABEL, "utf8").digest() : null; };
const mac = (key: Buffer, b: AttemptBinding, t: number, exp: number) =>
  createHmac("sha256", key).update(["M365-UPLOAD-ATTEMPT-V1", b.actorId, b.recordKey, b.driveId, b.folderId, b.name, String(b.sizeBytes), String(t), String(exp)].join("\n"), "utf8").digest("hex");

/** Issue the token at upload start. null = no secret is configured, so automatic confirmation is unavailable (explicit selection still works). */
export function issueUploadAttempt(b: AttemptBinding, nowMs: number = Date.now()): string | null {
  const key = keyOf(); if (!key || !b.actorId) return null;
  const exp = nowMs + TTL_MS;
  return `${nowMs}.${exp}.${mac(key, b, nowMs, exp)}`;
}
export type AttemptCheck = { ok: true; startedAtMs: number } | { ok: false; reason: "missing" | "invalid" | "expired" };
export function checkUploadAttempt(token: string | undefined | null, b: AttemptBinding, nowMs: number = Date.now()): AttemptCheck {
  const key = keyOf();
  if (!token || !key || !b.actorId) return { ok: false, reason: "missing" };
  const m = /^(\d{10,16})\.(\d{10,16})\.([0-9a-f]{64})$/.exec(token); if (!m) return { ok: false, reason: "invalid" };
  const t = Number(m[1]), exp = Number(m[2]), hex = m[3] as string;
  const want = Buffer.from(mac(key, b, t, exp), "hex"), got = Buffer.from(hex, "hex");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "invalid" };
  if (exp <= nowMs || exp - t !== TTL_MS || t > nowMs + 2 * 60 * 1000) return { ok: false, reason: "expired" };
  return { ok: true, startedAtMs: t };
}
export const ATTEMPT_UNPROVEN_MESSAGE = "This upload could not be tied to you and this folder, so it was not recorded automatically and nothing was sent again. If your file is in the folder, choose it explicitly below.";
