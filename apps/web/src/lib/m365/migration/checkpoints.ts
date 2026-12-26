// Resumable checkpoints in a JSON file. Rows are keyed by SHA-256 of the old key, so the file holds no file name, path or person. Written atomically (temp file, then rename): a crash
// leaves either the old or the new file, never half of one.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { sha256Hex } from "../hash";
import type { CheckpointEntry, CheckpointStore } from "./migrate";

export const rowId = (key: string) => sha256Hex(new TextEncoder().encode(key)).slice(0, 16);

export class FileCheckpoints implements CheckpointStore {
  private map = new Map<string, CheckpointEntry>();
  constructor(private readonly file: string) {
    if (existsSync(file)) {
      let doc: { version?: number; entries?: Record<string, CheckpointEntry> };
      try { doc = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error("The checkpoint file is not valid JSON. Move it aside to start again; nothing was changed."); }
      if (doc.version !== 1 || !doc.entries) throw new Error("The checkpoint file is not a version 1 checkpoint file.");
      for (const [k, v] of Object.entries(doc.entries)) this.map.set(k, v);
    }
  }
  get(key: string) { return this.map.get(rowId(key)); }
  set(key: string, e: CheckpointEntry) {
    this.map.set(rowId(key), e);
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, entries: Object.fromEntries(this.map) }, null, 1));
    renameSync(tmp, this.file);
  }
  get size() { return this.map.size; }
}
