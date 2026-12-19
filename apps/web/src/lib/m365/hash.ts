import { createHash } from "node:crypto";

/** Independently calculated SHA-256 (hex). A service-reported change tag or QuickXor is not byte identity, so the OS never uses one as proof. */
export const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && sha256Hex(a) === sha256Hex(b);
