import { NextResponse } from "next/server";
import { localTestCloud } from "@/lib/m365/runtime";
import type { FakeDrive } from "@/lib/m365/fake";

// LOCAL TEST CONTROL for the in-memory cloud stand-in. It exists only so a browser proof can do what a person does in Explorer or the browser (add, edit, rename, move or delete a file).
// It answers 404 unless the local test adapter is on, the app is NOT on Vercel, and the caller sends the cron secret. It never contacts Microsoft.
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const allowed = process.env.M365_LOCAL_TEST_ADAPTER === "1" && !process.env.VERCEL && !!process.env.CRON_SECRET && req.headers.get("x-local-test") === process.env.CRON_SECRET;
  if (!allowed) return new NextResponse("Not found", { status: 404 });
  const b = (await req.json()) as { drive?: string; op: string; path?: string[]; name?: string; text?: string; id?: string; state?: string; parentId?: string; size?: number; pageSize?: number; method?: string; address?: string; headers?: Record<string, string>; bodyBase64?: string | null; partId?: string; part?: number; parts?: number; materialise?: boolean; polls?: number; kind?: string; failOp?: string; status?: number; times?: number; lostReply?: boolean; lostSuccess?: boolean; readable?: boolean; complete?: boolean; entryKind?: string; entryId?: string };
  // Microsoft-only mode keeps one stand-in drive per owner-approved library (globalThis.__localPrivateDrives, created on first use). `drive` names one by its drive_ref; without it the pilot drive is used, as before.
  const privateDrives = (globalThis as { __localPrivateDrives?: Map<string, FakeDrive> }).__localPrivateDrives;
  if (b.op === "drives") return NextResponse.json({ drives: [...(privateDrives?.keys() ?? [])] });
  const cloud = b.drive ? privateDrives?.get(b.drive) : localTestCloud(process.env.M365_DRIVE_ID);
  if (!cloud) return NextResponse.json({ error: "no such drive" }, { status: 400 });
  const walk = async (segs: string[]) => {
    let cur = cloud.rootId;
    if (segs[0] === "Protected") { cur = cloud.protectedRootId; segs = segs.slice(1); }   // the Protected root is a sibling of the working root inside the library
    for (const s of segs) {
      let cursor: string | null = null; let hit: string | null = null;
      do { const p = await cloud.listChildren(cur, cursor); hit = p.items.find((i) => i.isFolder && i.name === s)?.id ?? null; cursor = hit ? null : p.nextCursor; } while (cursor);
      if (!hit) throw new Error(`no folder ${s}`);
      cur = hit;
    }
    return cur;
  };
  try {
    switch (b.op) {
      case "put": { const parent = await walk(b.path ?? []); const it = cloud.put(parent, b.name!, new TextEncoder().encode(b.text ?? ""), b.id ? { id: b.id } : {}); return NextResponse.json({ id: it.id, versionId: (await cloud.getItem(it.id))?.versionId }); }
      case "edit": { const it = cloud.edit(b.id!, new TextEncoder().encode(b.text ?? "")); return NextResponse.json({ id: it.id, versionId: it.versionId }); }
      case "folder": return NextResponse.json({ id: await walk(b.path ?? []) });
      // creates the folder chain (like a person making the folders in Explorer) and returns the last folder's id; existing folders are reused
      case "mkdir": { let cur = cloud.rootId; for (const seg of b.path ?? []) cur = (await cloud.ensureFolder(cur, seg)).id; return NextResponse.json({ id: cur }); }
      case "protect": cloud.setProtection(b.id!, (b.state ?? "unknown") as "restricted" | "inherited" | "unknown"); return NextResponse.json({ ok: true });
      case "list": { const out: { id: string; name: string; isFolder: boolean }[] = []; let cursor: string | null = null; const id = await walk(b.path ?? []); do { const pg = await cloud.listChildren(id, cursor); out.push(...pg.items.map((i) => ({ id: i.id, name: i.name, isFolder: i.isFolder }))); cursor = pg.nextCursor; } while (cursor); return NextResponse.json({ items: out }); }
      case "rename": cloud.rename(b.id!, b.name!); return NextResponse.json({ ok: true });
      case "move": cloud.move(b.id!, await walk(b.path ?? [])); return NextResponse.json({ ok: true });
      case "proves": cloud.provesProtection = b.state === "true"; return NextResponse.json({ ok: true });     // local test only: behave like the live adapter (cannot prove protection) or like the simulation
      case "moveId": cloud.move(b.id!, b.parentId!); return NextResponse.json({ ok: true });
      case "remove": cloud.remove(b.id!); return NextResponse.json({ ok: true });
      case "meta": { const parent = await walk(b.path ?? []); const it = cloud.putMeta(parent, b.name!, b.size ?? 0); return NextResponse.json({ id: it.id }); }
      case "pageSize": cloud.pageSize = b.pageSize ?? 200; return NextResponse.json({ ok: true });
      // HARNESS BRIDGE (test only, same guard as above): the browser's PUT to the fictional upload address is handed to the stand-in, which answers exactly as Microsoft's upload address would (slice rules, conflict fail). The bytes pass through THIS test route only, never through an application route.
      // A slice larger than the framework's 10 MB request limit for this route arrives in parts (partId, part, parts); the stand-in sees ONE request when the last part lands.
      case "upload": {
        let body: Uint8Array | null = b.bodyBase64 ? new Uint8Array(Buffer.from(b.bodyBase64, "base64")) : null;
        if ((b.parts ?? 1) > 1) {
          const held = (globalThis as unknown as { __m365Parts?: Map<string, Buffer[]> }); held.__m365Parts ??= new Map();
          const arr = held.__m365Parts.get(b.partId ?? "") ?? []; arr[b.part ?? 0] = Buffer.from(body ?? []); held.__m365Parts.set(b.partId ?? "", arr);
          if (arr.filter(Boolean).length < (b.parts ?? 1)) return NextResponse.json({ status: 0, json: null, partial: true });
          held.__m365Parts.delete(b.partId ?? ""); body = new Uint8Array(Buffer.concat(arr));
        }
        const r = await cloud.handleUploadRequest(b.method ?? "PUT", b.address ?? "", b.headers ?? {}, body); return NextResponse.json({ status: r.status, json: r.json ?? null });
      }
      // the fictional download address answered as Microsoft's pre-authenticated address would (bytes go back to the browser harness for comparison)
      case "download": { const r = cloud.handleDownloadRequest(b.address ?? ""); return NextResponse.json({ status: r.status, bytesBase64: r.bytes ? Buffer.from(r.bytes).toString("base64") : null }); }
      // read-out of the stand-in counters: bytes the SERVER read from Microsoft (relayed), bytes the browser PUT or fetched directly, calls by kind
      case "counters": { const calls: Record<string, number> = {}; for (const r of cloud.requests) calls[r] = (calls[r] ?? 0) + 1; return NextResponse.json({ bytesRelayedThroughServer: cloud.bytesRelayedThroughServer, directUploadBytes: cloud.directUploadBytes, directDownloadBytes: cloud.directDownloadBytes, calls, activeUploadSessions: cloud.activeUploadSessions }); }
      // make the next server-side copies asynchronous (the copy appears only when it completes) and keep them pending for N status polls; "settle" lets pending copies land
      case "copyMode": cloud.copyMaterialisesAtCompletion = !!b.materialise; cloud.copyPollsUntilDone = b.polls ?? 1; return NextResponse.json({ ok: true });
      case "settle": cloud.settleCopies(); return NextResponse.json({ ok: true });
      // inject a fault into the next upload-address requests of one method (a refused or dropped request, or a LOST REPLY: the request took effect, only the answer was lost)
      case "clearUploadFaults": cloud.clearUploadFaults(); return NextResponse.json({ ok: true });
      case "failUpload": cloud.failNextUpload({ method: (b.method ?? "PUT") as "PUT" | "GET" | "DELETE", kind: (b.kind === "status" ? "status" : "network"), status: b.status, times: b.times ?? 1, lostReply: !!b.lostReply }); return NextResponse.json({ ok: true });
      // inject a fault into the stand-in's own read operations (getItem, listChildren, ...): a temporary Microsoft read error, thrown N times (local test only, same guard)
      case "failNext": cloud.failNext({ op: b.failOp ?? "getItem", kind: (b.kind === "throttled" || b.kind === "timeout" ? b.kind : "unavailable") as "timeout" | "throttled" | "unavailable", times: b.times ?? 1, ...(b.lostSuccess ? { lostSuccess: true } : {}) }); return NextResponse.json({ ok: true });
      // FM proof (same guard): the identity of an item by id (name, parent) so a proof can show the SAME folder id before and after a move; a lost-success fault; a permission view the move guard must refuse to trust
      case "item": { const it = await cloud.getItem(b.id!); return NextResponse.json({ item: it ? { id: it.id, name: it.name, parentId: it.parentId, isFolder: it.isFolder, etag: it.etag, versionId: it.versionId } : null }); }
      case "permissions": cloud.setPermissions(b.id!, { readable: b.readable !== false, complete: b.complete !== false, entries: b.entryKind === "link" || b.entryKind === "unknown" ? [{ kind: b.entryKind, roles: ["read"] }] : b.entryKind === "group" ? [{ kind: "group", id: b.entryId ?? "g-extra", roles: ["read", "write"] }] : [] });   // "group": a named writer group (QA2: an extra writer on a child) return NextResponse.json({ ok: true });
      case "requests": return NextResponse.json({ requests: cloud.requests.length });
      default: return NextResponse.json({ error: "unknown op" }, { status: 400 });
    }
  } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
}
