// Logical keys vs physical SharePoint names. The LOGICAL key of a migrated file is `legacy:<record>:<slot>` (it feeds the opaque file name hash and the reference). It is never used as a folder name:
// SharePoint refuses ":" and several other characters, rewrites trailing dots and spaces, folds case and caps the length. The PHYSICAL folder for a record is a fixed-length lowercase hex segment derived from
// the full logical identity, so it is stable across runs, cannot collide (two different identities hash apart, and case never matters in hex), and is always an acceptable name.
import { sha256Hex } from "../hash";
import { folderSegments, opaqueName, physicalScopeSegment } from "../private-store";
import { isSafeSharePointName } from "./strict";
import type { MigrationRow } from "./migrate";

const enc = new TextEncoder();
export const logicalScope = (r: Pick<MigrationRow, "recordId" | "slot">) => `legacy:${r.recordId}:${r.slot ?? "file"}`;
/** `m-` + 32 hex characters: the one physical folder of a record's file. Deterministic and collision-safe. */
export { physicalScopeSegment };
/** Folder chain under the library root: <area>/<company id>/<physical record segment>. */
export const migrationFolderSegments = (r: Pick<MigrationRow, "family" | "companyId" | "recordId" | "slot">) => folderSegments(r.family, r.companyId, physicalScopeSegment(r));
/** The opaque file name of the copy (hash of the LOGICAL key; the same rule the app uses for every private file). */
export const migrationFileName = (r: Pick<MigrationRow, "family" | "companyId" | "recordId" | "slot" | "mime">) => opaqueName(r.family, r.companyId, logicalScope(r), r.mime);
/** True when every folder segment and the file name would be accepted by SharePoint as they stand. */
export const allSafe = (segments: string[], name: string) => [...segments, name].every(isSafeSharePointName);
