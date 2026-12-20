import { NextResponse } from "next/server";
import { localTestCloud } from "@/lib/m365/runtime";

// LOCAL TEST CONTROL for the in-memory cloud stand-in. It exists only so a browser proof can do what a person does in Explorer or the browser (add, edit, rename, move or delete a file).
// It answers 404 unless the local test adapter is on, the app is NOT on Vercel, and the caller sends the cron secret. It never contacts Microsoft.
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const allowed = process.env.M365_LOCAL_TEST_ADAPTER === "1" && !process.env.VERCEL && !!process.env.CRON_SECRET && req.headers.get("x-local-test") === process.env.CRON_SECRET;
  if (!allowed) return new NextResponse("Not found", { status: 404 });
  const cloud = localTestCloud(process.env.M365_DRIVE_ID);
  const b = (await req.json()) as { op: string; path?: string[]; name?: string; text?: string; id?: string; state?: string; parentId?: string; size?: number; pageSize?: number };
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
      case "protect": cloud.setProtection(b.id!, (b.state ?? "unknown") as "restricted" | "inherited" | "unknown"); return NextResponse.json({ ok: true });
      case "list": { const out: { id: string; name: string; isFolder: boolean }[] = []; let cursor: string | null = null; const id = await walk(b.path ?? []); do { const pg = await cloud.listChildren(id, cursor); out.push(...pg.items.map((i) => ({ id: i.id, name: i.name, isFolder: i.isFolder }))); cursor = pg.nextCursor; } while (cursor); return NextResponse.json({ items: out }); }
      case "rename": cloud.rename(b.id!, b.name!); return NextResponse.json({ ok: true });
      case "move": cloud.move(b.id!, await walk(b.path ?? [])); return NextResponse.json({ ok: true });
      case "proves": cloud.provesProtection = b.state === "true"; return NextResponse.json({ ok: true });     // local test only: behave like the live adapter (cannot prove protection) or like the simulation
      case "moveId": cloud.move(b.id!, b.parentId!); return NextResponse.json({ ok: true });
      case "remove": cloud.remove(b.id!); return NextResponse.json({ ok: true });
      case "meta": { const parent = await walk(b.path ?? []); const it = cloud.putMeta(parent, b.name!, b.size ?? 0); return NextResponse.json({ id: it.id }); }
      case "pageSize": cloud.pageSize = b.pageSize ?? 200; return NextResponse.json({ ok: true });
      case "requests": return NextResponse.json({ requests: cloud.requests.length });
      default: return NextResponse.json({ error: "unknown op" }, { status: 400 });
    }
  } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
}
