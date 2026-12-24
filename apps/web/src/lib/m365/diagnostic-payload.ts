// Temporary Microsoft capability diagnostic: the fixed names and the deterministic test file. Pure and importable from the browser. NOT RUN against anything real (Unverified).
// Removal plan: docs/enginious-os/modules/m365-capability-diagnostic-removal.md

export const DIAG_ENQUIRY_TITLE_PREFIX = "FICTIONAL - M365 PILOT";
export const DIAG_FOLDER = "_diagnostic";
export const DIAG_FILE = "diagnostic-seed.bin";
export const DIAG_COPY = "diagnostic-seed-copy.bin";
/** 1,310,720 bytes = 4 x 320 KiB: two upload slices of 655,360 (a multiple of 320 KiB), so the resume check has a slice boundary. */
export const DIAG_SIZE = 1_310_720;
export const DIAG_SLICE = 655_360;

/** The same bytes in the browser and on the server (a fixed-seed xorshift generator). Nothing random, nothing real. */
export function diagnosticBytes(): Uint8Array {
  const out = new Uint8Array(DIAG_SIZE);
  let s = 0x9e3779b9 >>> 0;
  for (let i = 0; i < out.length; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; out[i] = s & 0xff; }
  return out;
}

/** Byte-for-byte comparison (every byte, not a sample). */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const DIAG_CLEANUP_GUIDANCE = [
  `Nothing is deleted automatically. When the founder has read the report, a SharePoint owner removes exactly two disposable test files by hand:`,
  `1. In the working folder of the fictional enquiry, inside the folder "${DIAG_FOLDER}", delete only the file "${DIAG_FILE}".`,
  `2. In the Protected area, inside the folder "${DIAG_FOLDER}", delete only the file "${DIAG_COPY}".`,
  `3. Delete a "${DIAG_FOLDER}" folder itself only when it is now empty. If it holds anything else, leave it and tell the founder: the test will refuse to run again until the folders hold nothing but the test files.`,
  `Do not delete anything else, and do not permanently delete or purge anything: SharePoint's ordinary retention handles the deleted test files.`,
  `4. Remove M365_DIAGNOSTIC from the Production environment and redeploy, then follow the removal plan in docs/enginious-os/modules/m365-capability-diagnostic-removal.md.`,
];
