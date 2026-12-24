import { Client } from "pg";
import { buildWorld, id, D, S, T, WR, type Row, type World } from "../src/fmFixtures";
import type { RlsTestDatabase } from "../src/harness";

// QA2 support for the row 92 correction tests (fictional data only). Builds a READY job container with both child workspaces bound, the way the app does, and a few raw-SQL helpers.
export { buildWorld, id, D, S, T, WR };
export type { Row, World };
export const FP = (c: string) => c.repeat(64);
export const OK = JSON.stringify({ access_boundary: true, active_editing: true, linked_media: true, documents: true });

export interface Job { opp: string; proj: string; container: string; wsS: string; wsP: string; path: string; year: number }

/** A second, independent database session (for the concurrency tests). */
export async function session(db: RlsTestDatabase): Promise<Client> {
  const u = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres");
  u.pathname = `/${db.dbName}`;
  const c = new Client({ connectionString: u.toString() });
  await c.connect();
  return c;
}

export async function switchOn(w: World, opts: { fm1?: boolean; moves?: boolean; fm2?: boolean; boundary?: boolean } = {}): Promise<void> {
  const { fm1 = true, moves = true, fm2 = false, boundary = true } = opts;
  await w.admin(`select fm1_settings_set('${w.CO}', ${fm1}, ${moves})`);
  await w.admin(`select fm2_settings_set('${w.CO}', ${fm2})`);
  if (boundary) await w.admin(`select fm1_boundary_attest('${w.CO}', 'Fictional Owner', 'checked')`);
}

let seq = 0;
/** One enquiry with a ready container (Sales child bound), a linked project (project child bound), the three approved branch folders recorded. */
export async function readyJob(w: World, tag: string, opts: { project?: boolean } = {}): Promise<Job> {
  const n = ++seq;
  const opp = await w.opp(`OPP-Q2-${tag}-${n}`);
  const year = Number((await w.admin<{ y: string }>(`select extract(year from created_at at time zone 'UTC')::int y from crm_opportunities where id = '${opp}'`))[0]!.y);
  for (const [kind, name, item] of [["enquiries", "Enquiries", "BR-ENQ"], ["in_progress", "Projects in Progress", "BR-PRG"], ["completed", "Completed Projects", "BR-CMP"]] as const) {
    await w.admin(`select fm1_branch_record('${w.U.sara}', '${w.CO}', '${kind}', '${item}', '${name}', '${WR}', '${D}') where not exists (select 1 from fm1_branches where company_id = '${w.CO}' and kind = '${kind}')`);
  }
  const begun = await w.srv<Row>(`fm1_container_begin('${w.U.sara}', '${opp}', ${year}, 'Q2 Stand ${tag}${n}')`);
  const container = begun.id as string;
  const path = `Enquiries/${year}/${begun.intended_name}`;
  await w.srv(`fm1_container_confirm('${w.U.sara}', '${container}', 'ITEM-${tag}${n}', 'YEAR-${tag}${n}', '${path}', '${T}', '${S}', '${D}')`);
  const wsS = await w.srv<string>(`fm1_workspace_bind('${w.U.sara}', '${container}', 'enquiry', 'SALES-${tag}${n}', '${path}/Sales')`);
  let proj = "", wsP = "";
  if (opts.project !== false) {
    proj = await w.proj(`UAE-P-2027-Q2${n}`, opp);
    await w.srv(`fm1_container_link_project('${w.U.pm}', '${proj}')`);
    wsP = await w.srv<string>(`fm1_workspace_bind('${w.U.pm}', '${container}', 'project', 'PROJ-${tag}${n}', '${path}/Project')`);
  }
  return { opp, proj, container, wsS, wsP, path, year };
}

export const confirmAll = (w: World, t: string, actor: string, body = OK) => w.srv<Row>(`fm1_transition_confirm('${actor}', '${t}', '${body}'::jsonb)`);
export const cont = async (w: World, c: string) => (await w.admin(`select * from fm1_job_containers where id = '${c}'`))[0]!;
export const trans = async (w: World, t: string) => (await w.admin(`select * from fm1_transitions where id = '${t}'`))[0]!;

/** TEST AID (not product code): records complete, current evidence for every folder a move depends on (source parent, destination, job folder, both children), with the approved audiences set for the company first.
 *  Tests about the move, the transfers and the documents gate need a move that is otherwise safe; the evidence rules themselves are proved in fm_qa2_boundary_evidence.rls.test.ts. */
export const evidenceSql = (t: string, dest: string | null = null) => `
  select fm1_boundary_audience_set(c.company_id, x.role, x.fp, 'test') from (select distinct company_id from fm1_job_containers where id = (select container_id from fm1_transitions where id = '${t}')) c,
    (values ('container', '${"1".repeat(64)}'), ('sales_root', '${"2".repeat(64)}'), ('project_root', '${"3".repeat(64)}')) x(role, fp);
  insert into fm1_access_evidence (company_id, container_id, scope_role, drive_ref, item_id, complete, inherits, inherits_from, audience_fp, recorded_by)
  select c.company_id, c.id, r.key, c.drive_ref, r.value #>> '{}', true, false, null,
         case r.key when 'container' then '${"1".repeat(64)}' when 'sales_root' then '${"2".repeat(64)}' when 'project_root' then '${"3".repeat(64)}' else '${"7".repeat(64)}' end, (select id from auth.users limit 1)
    from fm1_transitions t join fm1_job_containers c on c.id = t.container_id,
         jsonb_each(fm1_access_roles(c, coalesce(${dest ? `'${dest}'` : "null"}, t.to_parent_item_id, (select b.item_id from fm1_branches b where b.company_id = c.company_id and b.kind = 'in_progress' and t.to_branch_kind = 'in_progress')), true)) r
   where t.id = '${t}'`;
