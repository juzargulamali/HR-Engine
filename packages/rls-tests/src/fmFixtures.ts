import { randomUUID } from "node:crypto";
import type { RlsTestDatabase } from "./harness";

// Fictional fixtures for the FM1/FM2 tests (row 92). A privileged connection builds them and acts as the trusted server; every user decision is observed as the signed-in person.
export const id = () => randomUUID();
export const T = "tenant-1", S = "site-1", D = "drive-1", WR = "WORK-ROOT", PR = "PROT-ROOT";
export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface World {
  CO: string; CO2: string;
  U: Record<"jz" | "sara" | "bob" | "pm" | "eng" | "mem" | "mkt" | "gone" | "x2" | "outsider", string>;
  admin: <R = Row>(sql: string) => Promise<R[]>;
  srv: <R = unknown>(expr: string) => Promise<R>;
  call: <R = unknown>(user: string, expr: string) => Promise<R>;
  org: string;
  opp: (ref: string, owner?: string, title?: string) => Promise<string>;
  oppIn: (company: string, ref: string, owner: string) => Promise<string>;
  proj: (ref: string, opp: string | null, pm?: string, status?: string) => Promise<string>;
  win: (opp: string) => Promise<void>;
  today: () => Promise<string>;
}

export async function buildWorld(db: RlsTestDatabase): Promise<World> {
  const CO = id(), CO2 = id();
  const U = { jz: id(), sara: id(), bob: id(), pm: id(), eng: id(), mem: id(), mkt: id(), gone: id(), x2: id(), outsider: id() };
  const admin = async <R = Row>(sql: string) => (await db.seed(sql)).rows as R[];
  const call = async <R = unknown>(user: string, expr: string): Promise<R> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: R })).v;
  const srv = async <R = unknown>(expr: string): Promise<R> => (await admin<{ v: R }>(`select ${expr} as v`))[0]!.v;
  await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Folders LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other LLC', 'AE', 'AED');
    insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@fm.test')`).join(", ")};`);
  await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`).catch(() => undefined);
  await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.bob}', '${CO}', '{}'), ('${U.gone}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{founder}');
    insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE'), ('${CO2}', 'OTH') on conflict do nothing;
    insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.mem}', '${CO}', '{}'), ('${U.mkt}', '${CO}', '{}'), ('${U.gone}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{founder}');
    insert into file_integration_settings (company_id, microsoft_enabled, cloud_files_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, true, '${T}', '${S}', '${D}', '${WR}', '${PR}');`);
  for (const u of [U.jz, U.sara, U.bob, U.pm, U.eng, U.mem, U.mkt, U.gone]) await admin(`insert into file_pilot_participants (company_id, user_id) values ('${CO}', '${u}') on conflict (company_id, user_id) do update set removed_at = null`);
  const org = (await db.asUserCommit(U.jz, async (c) => (await c(`select crm_create_organisation_profile(p_name => 'Fictional Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
  const opp = async (ref: string, owner: string = U.sara, title = "Fictional enquiry") => {
    const o = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) values ('${CO}', '${ref}', '${title}', 'qualified', 'referral', '${org}', '${owner}', '${owner}', 1000, 'AED') returning id`))[0]!.id;
    await admin(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${o}', '${CO}') on conflict do nothing`);
    return o;
  };
  const proj = async (ref: string, oppId: string | null, pm: string = U.pm, status = "in_progress") => {
    const p = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by, crm_opportunity_id) values ('${CO}', '${ref}', 'Fictional job', '${oppId ? "client" : "internal"}', '${status}', '${pm}', '${pm}', ${oppId ? `'${oppId}'` : "null"}) returning id`))[0]!.id;
    await admin(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${p}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${p}', '${pm}', 'pm'), ('${p}', '${U.eng}', 'member'), ('${p}', '${U.mem}', 'member'), ('${p}', '${U.mkt}', 'member');
      insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('project', '${p}', '${CO}') on conflict do nothing`);
    return p;
  };
  const win = async (o: string) => { await admin(`insert into crm_closures (opportunity_id, company_id, outcome, closed_by) values ('${o}', '${CO}', 'won', '${U.sara}')`); };
  const today = async () => (await admin<{ d: string }>(`select crm_today_dubai()::text d`))[0]!.d;
  const oppIn = async (company: string, ref: string, owner: string) => (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) values ('${company}', '${ref}', 'Fictional other', 'qualified', 'referral', '${org}', '${owner}', '${owner}', 10, 'AED') returning id`))[0]!.id;
  return { CO, CO2, U, admin, srv, call, org, opp, oppIn, proj, win, today };
}
