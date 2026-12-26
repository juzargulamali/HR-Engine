-- LOCAL-ONLY synthetic seed for the Microsoft-only storage browser proof (m365-only-run.sh). Applied AFTER packages/e2e-tests/local-stack/seed-file-pilot.sql on the throwaway database.
-- Fictional people only. Adds People & HR actors to the pilot company: an HR Admin, a line manager, the employee who owns the files, and another employee (the denied peer).
-- It also records the OWNER-APPROVED Microsoft libraries (what the owner SQL of row 102 does) and a letter template that needs no sign-off. The mode switch itself is NOT set here:
-- the run script calls the owner function file_storage_set_microsoft_only(true, ...) after the base data exists. Never run against a hosted project.
\set ON_ERROR_STOP on
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000fb101', 'hr@pilot.local'),
  ('00000000-0000-4000-8000-0000000fb102', 'mgr@pilot.local'),
  ('00000000-0000-4000-8000-0000000fb103', 'emp@pilot.local'),
  ('00000000-0000-4000-8000-0000000fb104', 'emp2@pilot.local');
insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id) values
  ('00000000-0000-4000-8000-0000000fe101', '00000000-0000-4000-8000-0000000fb101', 'H-HR',  '00000000-0000-4000-8000-0000000fa001', 'AE', 'Hana',  'Resources', '2024-01-01', null),
  ('00000000-0000-4000-8000-0000000fe102', '00000000-0000-4000-8000-0000000fb102', 'H-MGR', '00000000-0000-4000-8000-0000000fa001', 'AE', 'Max',   'Manager',   '2024-01-01', null),
  ('00000000-0000-4000-8000-0000000fe103', '00000000-0000-4000-8000-0000000fb103', 'H-EMP', '00000000-0000-4000-8000-0000000fa001', 'AE', 'Eve',   'Employee',  '2024-01-01', '00000000-0000-4000-8000-0000000fe102'),
  ('00000000-0000-4000-8000-0000000fe104', '00000000-0000-4000-8000-0000000fb104', 'H-EM2', '00000000-0000-4000-8000-0000000fa001', 'AE', 'Evan',  'Peer',      '2024-01-01', null);
insert into user_roles (user_id, role, company_id) values
  ('00000000-0000-4000-8000-0000000fb101', 'hr_admin', '00000000-0000-4000-8000-0000000fa001'),
  ('00000000-0000-4000-8000-0000000fb102', 'line_manager', '00000000-0000-4000-8000-0000000fa001');
-- no sign-off, so the employee may open the letter as soon as HR issues it
insert into letter_templates (id, company_id, template_type, name, body_template, requires_approval) values
  ('00000000-0000-4000-8000-0000000fc101', '00000000-0000-4000-8000-0000000fa001', 'noc', 'Fictional no-objection letter', 'This fictional letter confirms that {{employee.full_name}} works at Fictional Expo LLC.', false);
-- the owner-approved libraries (one per access group, each its own drive). tenant_ref must equal M365_TENANT_ID in the app environment (tenant-local); the root item is the stand-in's own.
insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values
  ('00000000-0000-4000-8000-0000000fa001', 'hr',         'tenant-local', 'site-hr',         'drive-hr',         'root-hr'),
  ('00000000-0000-4000-8000-0000000fa001', 'commercial', 'tenant-local', 'site-commercial', 'drive-commercial', 'root-commercial'),
  ('00000000-0000-4000-8000-0000000fa001', 'shared',     'tenant-local', 'site-shared',     'drive-shared',     'root-shared');
