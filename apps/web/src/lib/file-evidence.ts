/**
 * The evidence that identifies the file a person chose: its SHA-256, computed in the browser before anything is sent. The server compares it with the bytes that actually arrived, so "same name and same
 * size" is never taken as proof that bytes already waiting at a location are this file. Returns undefined where the browser cannot compute it (the server then refuses to reuse waiting bytes).
 */
export async function fileSha256(file: Blob): Promise<string | undefined> {
  try {
    const subtle = globalThis.crypto?.subtle; if (!subtle) return undefined;
    const digest = new Uint8Array(await subtle.digest("SHA-256", await file.arrayBuffer()));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch { return undefined; }
}
