// SIMULATED Microsoft for the owner-operated CLI rehearsal: the strict in-memory drives, with their state kept in a JSON file between PROCESSES so a restart sees what the previous process left (a copy that landed, a
// version, a permission list). Nothing here talks to a network. It exists to prove restart behaviour; it says nothing about a real tenant.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { FakeDrive } from "../fake";
import type { AccessGroup, PrivateLibrary } from "../private-store";
import type { CloudFilePort } from "../types";
import type { AccessPolicy } from "./access";
import { strictSharePoint } from "./strict";

export const SIM_TENANT = "sim-tenant";
export const SIM_LIBRARY: Record<AccessGroup, { driveId: string; rootId: string; siteRef: string }> = {
  hr: { driveId: "d-hr", rootId: "root-hr", siteRef: "sim-site-hr" }, commercial: { driveId: "d-com", rootId: "root-com", siteRef: "sim-site-commercial" }, shared: { driveId: "d-sh", rootId: "root-sh", siteRef: "sim-site-shared" },
};
export type SimDrives = Record<AccessGroup, FakeDrive>;
export const newSimDrives = (): SimDrives => ({ hr: new FakeDrive("d-hr", "root-hr"), commercial: new FakeDrive("d-com", "root-com"), shared: new FakeDrive("d-sh", "root-sh") });

type Internals = { items: Map<string, { item: unknown; versions: { v: unknown; bytes: Uint8Array }[] }>; permissions: Map<string, unknown>; sessions: Map<string, { chunks: Uint8Array[] } & Record<string, unknown>>; seq: number };
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const inner = (d: FakeDrive) => d as unknown as Internals;

export function dumpDrive(d: FakeDrive) {
  const x = inner(d);
  return {
    seq: x.seq,
    items: [...x.items.entries()].map(([id, s]) => [id, { item: s.item, versions: s.versions.map((v) => ({ v: v.v, bytes: b64(v.bytes) })) }]),
    permissions: [...x.permissions.entries()],
    sessions: [...x.sessions.entries()].map(([id, s]) => [id, { ...s, chunks: s.chunks.map(b64) }]),
  };
}
export function loadDrive(d: FakeDrive, doc: ReturnType<typeof dumpDrive>) {
  const x = inner(d);
  x.seq = doc.seq;
  x.items = new Map(doc.items.map(([id, s]) => [id as string, { item: (s as { item: unknown }).item, versions: (s as { versions: { v: unknown; bytes: string }[] }).versions.map((v) => ({ v: v.v, bytes: unb64(v.bytes) })) }]));
  x.permissions = new Map(doc.permissions as [string, unknown][]);
  x.sessions = new Map((doc.sessions as [string, { chunks: string[] }][]).map(([id, s]) => [id, { ...s, chunks: s.chunks.map(unb64) }]));
}
export function loadState(file: string, drives: SimDrives) {
  if (!existsSync(file)) {                                                                       // a NEW simulated tenant: ids are unique across tenants, as Microsoft's are (never reused between two rehearsals)
    for (const g of Object.keys(drives) as AccessGroup[]) inner(drives[g]).seq = 1_000_000 + Math.floor(Math.random() * 900_000_000);
    return;
  }
  const doc = JSON.parse(readFileSync(file, "utf8")) as { version: number; drives: Record<AccessGroup, ReturnType<typeof dumpDrive>> };
  if (doc.version !== 1) throw new Error("The simulated state file is not a version 1 file.");
  for (const g of Object.keys(drives) as AccessGroup[]) if (doc.drives[g]) loadDrive(drives[g], doc.drives[g]);
}
export function saveState(file: string, drives: SimDrives) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, drives: { hr: dumpDrive(drives.hr), commercial: dumpDrive(drives.commercial), shared: dumpDrive(drives.shared) } }));
  renameSync(tmp, file);
}

/** SIMULATED owner provisioning: each library root shows exactly the readers the owner's evidence file lists for the companies it names. Without an evidence file nothing is granted. */
export function provisionSimulatedAccess(drives: SimDrives, policy: AccessPolicy | null, companyIds: string[]) {
  for (const g of Object.keys(drives) as AccessGroup[]) {
    if (inner(drives[g]).permissions.has(drives[g].rootId)) continue;           // already provisioned (an earlier process): never overwrite what the state file shows
    const ids = new Set<string>(); if (policy) for (const c of companyIds) for (const r of policy(g, c)?.readers ?? []) ids.add(r);
    drives[g].setPermissions(drives[g].rootId, { entries: [...ids].map((id) => ({ kind: "group" as const, id, roles: ["read"] })) });
  }
}

export function simulatedLibrary(drives: SimDrives) {
  return async (g: AccessGroup): Promise<{ ok: true; lib: PrivateLibrary; port: CloudFilePort }> => ({ ok: true, lib: { group: g, tenantRef: SIM_TENANT, siteRef: SIM_LIBRARY[g].siteRef, driveId: drives[g].driveId, rootItemId: drives[g].rootId }, port: strictSharePoint(drives[g]) });
}
/** The upload transport for the simulated drives: routes each direct-upload address to the drive that issued it. */
export function simulatedFetch(drives: SimDrives): typeof fetch {
  const which = (url: string): FakeDrive => Object.values(drives).find((d) => url.includes(d.driveId)) ?? drives.hr;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
    const r = await which(String(input)).handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body);
    return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
  }) as typeof fetch;
}
