-- LOCAL-ONLY synthetic seed for the Sales to Projects file pilot proof (throwaway database from build-db.sh). Fictional people and companies only. Never run against a hosted project.
\set ON_ERROR_STOP on
insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
update countries set working_weekdays = array[1,2,3,4,5] where code = 'AE';
insert into companies (id, legal_name, country_code, default_currency) values
  ('00000000-0000-4000-8000-0000000fa001', 'Fictional Expo LLC', 'AE', 'AED'),
  ('00000000-0000-4000-8000-0000000fa002', 'Fictional Other LLC', 'AE', 'AED');
insert into departments (id, company_id, name) values
  ('00000000-0000-4000-8000-0000000fd001', '00000000-0000-4000-8000-0000000fa001', 'Production Studio'),
  ('00000000-0000-4000-8000-0000000fd002', '00000000-0000-4000-8000-0000000fa001', 'Field Operations');

-- id suffix: 0000000000X? ; kept readable in the table below
create temp table people (n text, id uuid, first_name text, last_name text, company uuid, dept uuid);
insert into people values
  ('jz',      '00000000-0000-4000-8000-0000000fb001', 'Jazz',   'Founder',   '00000000-0000-4000-8000-0000000fa001', null),
  ('omar',    '00000000-0000-4000-8000-0000000fb002', 'Omar',   'Owner',     '00000000-0000-4000-8000-0000000fa001', null),
  ('sara',    '00000000-0000-4000-8000-0000000fb003', 'Sara',   'Peer',      '00000000-0000-4000-8000-0000000fa001', null),
  ('lina',    '00000000-0000-4000-8000-0000000fb004', 'Lina',   'Former',    '00000000-0000-4000-8000-0000000fa001', null),
  ('rev',     '00000000-0000-4000-8000-0000000fb005', 'Rami',   'Revoked',   '00000000-0000-4000-8000-0000000fa001', null),
  ('off',     '00000000-0000-4000-8000-0000000fb006', 'Ines',   'Inactive',  '00000000-0000-4000-8000-0000000fa001', null),
  ('foreign', '00000000-0000-4000-8000-0000000fb007', 'Fadi',   'Foreign',   '00000000-0000-4000-8000-0000000fa002', null),
  ('pm',      '00000000-0000-4000-8000-0000000fb008', 'Paula',  'Manager',   '00000000-0000-4000-8000-0000000fa001', '00000000-0000-4000-8000-0000000fd001'),
  ('vid',     '00000000-0000-4000-8000-0000000fb009', 'Vera',   'Video',     '00000000-0000-4000-8000-0000000fa001', '00000000-0000-4000-8000-0000000fd001'),
  ('arb',     '00000000-0000-4000-8000-0000000fb00a', 'Amal',   'Arabic',    '00000000-0000-4000-8000-0000000fa001', '00000000-0000-4000-8000-0000000fd001'),
  ('hw',      '00000000-0000-4000-8000-0000000fb00b', 'Hadi',   'Hardware',  '00000000-0000-4000-8000-0000000fa001', '00000000-0000-4000-8000-0000000fd002'),
  ('out',     '00000000-0000-4000-8000-0000000fb00c', 'Omid',   'Outsider',  '00000000-0000-4000-8000-0000000fa001', '00000000-0000-4000-8000-0000000fd002'),
  ('gone',    '00000000-0000-4000-8000-0000000fb00d', 'Gina',   'Removed',   '00000000-0000-4000-8000-0000000fa001', '00000000-0000-4000-8000-0000000fd002'),
  ('spec',    '00000000-0000-4000-8000-0000000fb00e', 'Sami',   'Specialist','00000000-0000-4000-8000-0000000fa001', '00000000-0000-4000-8000-0000000fd001');
insert into auth.users (id, email) select id, n || '@pilot.local' from people;
insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, department_id)
  select gen_random_uuid(), id, 'P-' || n, company, 'AE', first_name, last_name, '2024-01-01', dept from people;

insert into crm_company_grants (user_id, company_id, capabilities)
  select id, company, case when n = 'jz' then '{founder}'::text[] else '{}'::text[] end from people where n in ('jz', 'omar', 'sara', 'lina', 'rev', 'off', 'foreign');
update crm_company_grants set revoked_at = now() where user_id = '00000000-0000-4000-8000-0000000fb005';
update profiles set is_active = false where id = '00000000-0000-4000-8000-0000000fb006';

insert into proj_company_settings (company_id, reference_code) values ('00000000-0000-4000-8000-0000000fa001', 'UAE') on conflict do nothing;
insert into proj_company_grants (user_id, company_id, capabilities)
  select id, company, case when n = 'jz' then '{founder}'::text[] else '{}'::text[] end from people where n in ('jz', 'pm', 'vid', 'arb', 'hw', 'out', 'gone', 'spec');

-- Microsoft switch: stored OFF here. The proof turns it on for the Expo company only, through the owner-style statement below, after proving the disabled state.
-- The owner-approved working and Protected folder identities are the in-memory test adapter's own ("root" and "protected-root"); a configuration that differs is refused.
insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref)
  values ('00000000-0000-4000-8000-0000000fa001', false, 'tenant-local', 'site-local', 'drive-local', 'root', 'protected-root');
