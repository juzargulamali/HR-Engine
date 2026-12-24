import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { RlsTestDatabase } from "../src/harness";
import { buildWorld, D, S, T, type World } from "../src/fmFixtures";
import { makeClient } from "./fm_qa2_srv_support";

/**
 * QA3 UI (FM-08, FM-13, FM-146), row 92 (unpublished): the page load names the activation of every project requirement (title, zone, reference), so two activations whose requirements read the same
 * ("Final export", English) can be told apart without a call per item, and the action chosen on one row changes ONLY that row's activation. Real server code (seedRequirements, loadFm2Items,
 * loadFm2MyWork, assignItem, attachItemFile) against the real row 92 functions. Fictional data. Nothing hosted, no Microsoft call.
 */
const state = vi.hoisted(() => ({ user: "", make: null as null | ((role: string, user: string | null) => unknown) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.make!("authenticated", state.user || null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => state.make!("service_role", null) }));

/* eslint-disable @typescript-eslint/no-explicit-any */
const web = (p: string) => path.resolve(import.meta.dirname, "../../../apps/web/src", p);
const load = (p: string): Promise<Record<string, any>> => import(/* @vite-ignore */ web(p));
let loadFm2Items: any, loadFm2MyWork: any, assignItem: any, attachItemFile: any, seedRequirements: any, loadMoreFm2Items: any;

describe("QA3 UI: the activation of a requirement is named by the page load; an action changes only its own activation", () => {
  const db = new RlsTestDatabase();
  let w: World; let pool: Pool; let P = ""; const acts: { id: string; key: string; title: string; zone: string }[] = [];

  beforeAll(async () => {
    process.env.M365_TENANT_ID = T; process.env.M365_SITE_ID = S; process.env.M365_DRIVE_ID = D; process.env.M365_CLIENT_ID = "client-fictional";
    const [data, acts2] = await Promise.all([load("lib/fm2/data.ts"), load("lib/actions/fm2Accountability.ts")]);
    ({ loadFm2Items, loadFm2MyWork } = data); ({ assignItem, attachItemFile, seedRequirements, loadMoreFm2Items } = acts2);
    await db.setup();
    pool = new Pool({ connectionString: (() => { const u = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres"); u.pathname = `/${db.dbName}`; return u.toString(); })() });
    state.make = (role, user) => makeClient(pool, role, user);
    w = await buildWorld(db);
    await w.admin(`select fm2_settings_set('${w.CO}', true)`);
    const E = await w.opp("OPP-A-0001");
    P = await w.proj("UAE-A-0001", E);
    // eight confirmed activations, each with a bilingual content section: the real template gives 3 project items + 8 x 6 = 51. Two titles repeat in different zones (and every English Final export reads the same).
    const defs = [["D001", "Entrance", "Welcome wall"], ["D002", "Atrium", "Welcome wall"], ["D003", "Entrance", "Floor display"], ["D004", "Stage", "Main screen"], ["D005", "Stage", "Side screen"], ["D006", "Hall A", "Ticket kiosk"], ["D007", "Hall B", "Ticket kiosk"], ["D008", "", "Power cabinet"]] as const;
    for (const [key, zone, title] of defs) {
      const id = (await w.admin<{ id: string }>(`insert into proj_dp_items (project_id, item_key, zone, title, released_at, released_by) values ('${P}', '${key}', '${zone}', '${title}', now(), '${w.U.pm}') returning id`))[0]!.id;
      await w.admin(`insert into proj_dp_lines (project_id, item_id, line_key, section, description) values ('${P}', '${id}', 'L${key}', 'content', 'render')`);
      for (const l of ["en", "ar"]) await w.admin(`insert into proj_trk_item_langs (item_id, project_id, language, applicable) values ('${id}', '${P}', '${l}', true)`);
      acts.push({ id, key, title, zone });
    }
    state.user = w.U.pm;
    expect(await seedRequirements({ scope: "project", scopeId: P })).toMatchObject({ error: null, seeded: 51 });
  }, 240_000);
  afterAll(async () => { await pool?.end(); await db.teardown(); });

  const finalEn = (a: { id: string }) => `select id from fm2_items where scope_id = '${P}' and activation_item_id = '${a.id}' and category = 'final_export' and language = 'en'`;
  async function pages() {
    // Put the English Final export of activation 4 at rank 50 and of activation 5 at rank 51 (open items without a date sort last, dated ones first), so the same label is split by the page boundary.
    state.user = w.U.pm;
    // (the two undated items tie on everything but the id, so the lower id is rank 50: which activation that is is not fixed, only that they are split)
    const x = (await w.admin<{ id: string }>(finalEn(acts[3]!)))[0]!.id, y = (await w.admin<{ id: string }>(finalEn(acts[4]!)))[0]!.id;
    const [t1, t2] = x < y ? [x, y] : [y, x]; const actOf = (id: string) => (id === x ? acts[3]! : acts[4]!);
    await w.admin(`update fm2_items set due_date = current_date + 30 where scope_id = '${P}' and id not in ('${t1}', '${t2}')`);
    const p1 = await loadFm2Items("project", P); const p2 = await loadMoreFm2Items("project", P, 50);
    if (p1.kind !== "ok" || p2.kind !== "ok") throw new Error("list");
    return { p1, p2, t1, t2, a1: actOf(t1), a2: actOf(t2) };
  }

  it("A1. the one page load carries each activation's title, zone and reference (no call per item); enquiry and general items carry none; only the client-facing items are external", async () => {
    const { p1, p2, t1, t2, a1, a2 } = await pages();
    expect(p1.items).toHaveLength(50); expect(p2.items).toHaveLength(1); expect(p1.total).toBe(51);
    expect(p1.items[49]!.id).toBe(t1); expect(p2.items[0]!.id).toBe(t2);                         // the same label "Final export" (English), one on each side of the page boundary
    expect(p1.items[49]).toMatchObject({ label: "Final export", language: "en", activation: { key: a1.key, zone: a1.zone, title: a1.title } });
    expect(p2.items[0]).toMatchObject({ label: "Final export", language: "en", activation: { key: a2.key, zone: a2.zone, title: a2.title } });
    const all = [...p1.items, ...p2.items];
    expect(all.filter((i: any) => i.activationItemId === null)).toHaveLength(3);
    expect(all.filter((i: any) => i.activationItemId === null).every((i: any) => i.activation === null)).toBe(true);
    expect(all.filter((i: any) => i.activationItemId !== null).every((i: any) => typeof i.activation?.title === "string" && /^D00\d$/.test(i.activation.key))).toBe(true);
    expect(all.every((i: any) => i.external === false)).toBe(true);                             // none of these asks the client for anything
    expect(new Set(all.filter((i: any) => i.label === "Final export" && i.language === "en").map((i: any) => i.activation.key)).size).toBe(8);
  });

  it("A2. My Work carries the same activation identity", async () => {
    await w.admin(`update fm2_items set owner_id = '${w.U.pm}' where scope_id = '${P}' and activation_item_id = '${acts[0]!.id}'`);
    state.user = w.U.pm;
    const l = await loadFm2MyWork(undefined, undefined, { kind: "project" });
    if (l.kind !== "ok") throw new Error("list");
    const mine = l.items.filter((i: any) => i.activationItemId === acts[0]!.id);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((i: any) => i.activation?.key === "D001" && i.activation?.title === "Welcome wall")).toBe(true);
  });

  it("A3. a person who cannot read the project's details is not given its activation titles", async () => {
    state.user = w.U.sara;
    const l = await loadFm2Items("project", P);
    expect(l.kind === "ok" ? l.items.length : 0).toBe(0);                                         // refused or empty: no title reaches them
  });

  it("A4. attach and assign on the selected item (one on each side of the page boundary) change only that item's activation", async () => {
    const { p2, t1, t2, a2 } = await pages(); state.user = w.U.pm;
    const file = (await w.admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${P}', 'link', 'Final render', 'https://example.test/f', '${w.U.eng}') returning id`))[0]!.id;
    const snap = async () => JSON.stringify(await w.admin(`select id, owner_id, due_date, proj_file_id, revision, outcome from fm2_items where scope_id = '${P}' order by id`));
    const before = JSON.parse(await snap()) as { id: string; owner_id: string | null; proj_file_id: string | null }[];
    const sel = p2.items[0]!;                                                                      // the English Final export of the activation at rank 51, found on page 2
    expect(await attachItemFile({ scope: "project", scopeId: P, itemId: sel.id, expectedRevision: sel.revision, fileId: file })).toEqual({ error: null });
    expect(await assignItem({ scope: "project", scopeId: P, itemId: sel.id, expectedRevision: sel.revision + 1, ownerId: w.U.eng })).toEqual({ error: null });
    const after = JSON.parse(await snap()) as typeof before;
    const changed = after.filter((r, i) => JSON.stringify(r) !== JSON.stringify(before[i]));
    expect(changed.map((r) => r.id)).toEqual([t2]);                                                // exactly the selected item; the identical-looking item of the other activation (t1, on page 1) is untouched
    expect(after.find((r) => r.id === t2)).toMatchObject({ proj_file_id: file, owner_id: w.U.eng });
    expect(after.find((r) => r.id === t1)).toMatchObject({ proj_file_id: null, owner_id: null });
    expect((await w.admin<{ a: string }>(`select activation_item_id a from fm2_items where id = '${t2}'`))[0]!.a).toBe(a2.id);
  });
});
