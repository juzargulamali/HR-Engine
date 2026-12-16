#!/usr/bin/env bash
# LOCAL SYNTHETIC fixtures for the boundary checks (module-checks.mjs, round 2). ADDITIVE and IDEMPOTENT: it never resets the database and never edits a login, role or grant that another seed made.
# Run it AFTER `/tmp/reseed.sh` and `seed/populated-modules.sh` (it needs the long-name employee 00000000-0000-4000-8000-0000d0006001, the AE and PL companies and the performance cycle 9001).
# Refuses unless the database is hr_local_stack on 127.0.0.1. Every name, number and marker is fictional ("FICT-..." / "Fictional ..."); example.invalid addresses cannot receive mail.
#
# What it adds
#   1. Private-contact and birth-date markers, a bank marker, a goal, a leave reason and an appraisal text on the long-name employee (marker table printed at the end; MARKERS below).
#   2. sysadmin.unlinked@  a PURE System Administrator: sys_admin role, NO linked employee (admin@ is linked to the employee "Sam Sysadmin", so it is not one).
#   3. emp.unrelated@      an ordinary employee of the AE company with no HR role, no grant and no reporting line to the long-name or managerless employee.
#   4. a MANAGERLESS employee "Noor Noboss" (manager_id null, no login) with the same data classes as the long-name employee, different markers.
#   5. pol.exec.nogrant@   an executive equivalent to pol.exec@ (CEO role for Poland, Inventory founder of the Polish company, employee of the Polish company) that holds NO Project Budget grant:
#                          pol.exec@ holds an explicit active Finance grant on the UAE company (seed/budget.sh, "Finance 2"); this login does not. Same UAE budgets, same markers.
# Usage: bash os-shell-checks/seed/boundary-fixtures.sh
set -euo pipefail
export PGPASSWORD="${PGPASSWORD:-postgres}"
P="psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq"
GUARD=$($P -c "select current_database() || '@' || coalesce(host(inet_server_addr()), 'local-socket')" 2>/dev/null || true)
case "$GUARD" in hr_local_stack@127.0.0.1|hr_local_stack@::1|hr_local_stack@local-socket) ;; *) echo "REFUSED: this seed is for the local database hr_local_stack on 127.0.0.1 only (got '${GUARD:-no connection}')" >&2; exit 2;; esac
AE=00000000-0000-4000-8000-00000000a001; PL=00000000-0000-4000-8000-00000000a002; U=00000000-0000-4000-8000
fid() { printf '00000000-0000-4000-8000-0000d%07d' "$1"; }
E() { echo "$U-0000000000e$1"; }
LONGEMP=$(fid 6001); NOBOSS=$(fid 7001); UNREL=$(fid 7002); TWIN=$(fid 7003)
CYC=$(fid 9001)
[ "$($P -c "select count(*) from employees where id='$LONGEMP'")" = 1 ] && [ "$($P -c "select count(*) from performance_cycles where id='$CYC'")" = 1 ] || { echo "run seed/populated-modules.sh first (the long-name employee and the performance cycle are missing)" >&2; exit 1; }
# logins in this local stack are rows in auth.users (a trigger makes the profile); the shared local password is in lib.mjs
UX_SYSADMIN=$U-0000000000c1; UX_UNREL=$U-0000000000c2; UX_TWIN=$U-0000000000c3; UX_FIN=$U-0000000000c4; FINONLY=$(fid 7004)

# ---- 1. markers on the long-name employee (contact, birth date, bank, goal, leave reason, appraisal text). The pay (77777.77) and passport (FICT-PASS-7771) are already there (populated-modules.sh).
$P -c "update employees set personal_email='long.private.6001@example.invalid', phone='+971 50 000 6001', date_of_birth='1987-03-14' where id='$LONGEMP' and personal_email is null"
$P -c "update compensation_details set payment_method='bank_transfer', bank_name='Fictional Bank 6001', bank_iban='FICT-IBAN-6001', bank_swift='FICTAEXX601' where id='$(fid 6301)' and bank_iban is null"

# ---- 2/3/5. logins
$P -c "insert into auth.users (id, email) values ('$UX_SYSADMIN','sysadmin.unlinked@e2e.local'), ('$UX_UNREL','emp.unrelated@e2e.local'), ('$UX_TWIN','pol.exec.nogrant@e2e.local') on conflict (id) do nothing"
$P -c "insert into user_roles (user_id, role, company_id, country_code) select '$UX_SYSADMIN','sys_admin',null,null where not exists (select 1 from user_roles where user_id='$UX_SYSADMIN' and role='sys_admin' and revoked_at is null)"
# a Finance-only login: an active Finance grant on the UAE company, a linked employee record, no HR, executive, manager or administrator role (legitimate employee metadata access, no private-field right)
$P -c "insert into auth.users (id, email) values ('$UX_FIN','fin.only@e2e.local') on conflict (id) do nothing"
$P -c "insert into user_roles (user_id, role, company_id, country_code) select '$UX_FIN','finance','$AE',null where not exists (select 1 from user_roles where user_id='$UX_FIN' and role='finance' and revoked_at is null)"
# the twin holds the same HR role as pol.exec@ (CEO for the country PL) and the same Inventory grant (founder of the Polish company), and no budget grant at all
$P -c "insert into user_roles (user_id, role, company_id, country_code) select '$UX_TWIN','ceo',null,'PL' where not exists (select 1 from user_roles where user_id='$UX_TWIN' and role='ceo' and revoked_at is null)"
$P -c "insert into inv_company_grants (user_id, company_id, capabilities, note) select '$UX_TWIN','$PL','{founder}','local seed: boundary twin of pol.exec@, no budget grant' where not exists (select 1 from inv_company_grants where user_id='$UX_TWIN' and company_id='$PL' and revoked_at is null)"

# ---- employees (the twin copies pol.exec@'s employee row shape: Polish company, no manager, same job title)
$P -c "insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title, manager_id, personal_email, phone, date_of_birth) values
  ('$NOBOSS', null, 'FICT-7001', '$AE', 'AE', 'Noor', 'Noboss', '2025-06-01', 'Fictional Managerless Analyst', null, 'noboss.private.7001@example.invalid', '+971 50 000 7001', '1991-07-21'),
  ('$UNREL', '$UX_UNREL', 'FICT-7002', '$AE', 'AE', 'Una', 'Unrelated', '2025-06-01', 'Fictional Unrelated Coordinator', '$(E 3)', 'unrelated.private.7002@example.invalid', '+971 50 000 7002', '1993-11-02'),
  ('$FINONLY', '$UX_FIN', 'FICT-7004', '$AE', 'AE', 'Fiona', 'Finance-Only', '2025-06-01', 'Fictional Finance Analyst', '$(E 3)', 'finonly.private.7004@example.invalid', '+971 50 000 7004', '1990-05-09'),
  ('$TWIN', '$UX_TWIN', 'FICT-7003', '$PL', 'PL', 'Piotr', 'Prezes-Nogrant', '2024-01-01', (select job_title from employees where id='$(E 8)'), null, null, null, null)
  on conflict (id) do nothing"

# ---- the managerless employee's data classes (pay, bank, passport, contract, goal, leave, appraisal), all with their own markers
HRU=$U-0000000000a2
$P -c "insert into compensation_details (id, employee_id, effective_from, base_salary, allowances, currency, is_current, created_by, payment_method, bank_name, bank_iban, bank_swift) values
  ('$(fid 7301)', '$NOBOSS', '2025-06-01', 66666.66, '{}', 'AED', true, '$HRU', 'bank_transfer', 'Fictional Bank 7001', 'FICT-IBAN-7001', 'FICTAEXX701') on conflict (id) do nothing"
$P -c "insert into identity_documents (id, employee_id, document_type, document_number, issuing_country, issue_date, expiry_date, created_by) values
  ('$(fid 7401)', '$NOBOSS', 'passport', 'FICT-PASS-7001', 'AE', current_date - 800, current_date + 900, '$HRU') on conflict (id) do nothing"
$P -c "insert into employment_contracts (id, employee_id, contract_type, start_date, is_current, version_no, created_by) values
  ('$(fid 7501)', '$NOBOSS', 'permanent', '2025-06-01', true, 1, '$HRU') on conflict (id) do nothing"

# goals, leave requests and appraisals for both employees (the manager-only and HR-only classes)
$P -c "insert into goals (id, employee_id, cycle_id, title, description, weight_percent, target_date, status) values
  ('$(fid 7201)', '$LONGEMP', '$CYC', 'Fictional goal marker LONG-GOAL-6001', 'Fictional description', 100, current_date + 30, 'in_progress'),
  ('$(fid 7202)', '$NOBOSS',  '$CYC', 'Fictional goal marker NOBOSS-GOAL-7001', 'Fictional description', 100, current_date + 30, 'in_progress') on conflict (id) do nothing"
$P -c "insert into appraisals (id, employee_id, cycle_id, appraiser_id, overall_rating, strengths, areas_for_improvement, status, quality_of_work_rating, productivity_rating, initiative_rating, teamwork_rating, punctuality_rating) values
  ('$(fid 7101)', '$LONGEMP', '$CYC', '$U-0000000000a4', 3, 'Fictional appraisal text marker LONG-APPRAISAL-6001', 'Fictional area for improvement 6001', 'submitted', 3, 3, 3, 3, 3),
  ('$(fid 7102)', '$NOBOSS',  '$CYC', '$U-0000000000a2', 3, 'Fictional appraisal text marker NOBOSS-APPRAISAL-7001', 'Fictional area for improvement 7001', 'submitted', 3, 3, 3, 3, 3) on conflict (id) do nothing"
$P -c "insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, reason, status) values
  ('$(fid 7601)', '$LONGEMP', 'annual', current_date + 50, current_date + 51, 2, 'Fictional leave reason marker LONG-LEAVE-6001', 'approved'),
  ('$(fid 7602)', '$NOBOSS',  'annual', current_date + 50, current_date + 51, 2, 'Fictional leave reason marker NOBOSS-LEAVE-7001', 'approved') on conflict (id) do nothing"

cat <<'EOF'
boundary fixtures ready. MARKERS (fictional):
  long-name employee 0000d0006001: personal email long.private.6001@example.invalid | phone +971 50 000 6001 | date of birth 1987-03-14 | bank FICT-IBAN-6001 | pay 77,777.77 | passport FICT-PASS-7771 | goal LONG-GOAL-6001 | leave reason LONG-LEAVE-6001 | appraisal LONG-APPRAISAL-6001
  managerless Noor Noboss 0000d0007001: personal email noboss.private.7001@example.invalid | phone +971 50 000 7001 | date of birth 1991-07-21 | bank FICT-IBAN-7001 | pay 66,666.66 | passport FICT-PASS-7001 | goal NOBOSS-GOAL-7001 | leave reason NOBOSS-LEAVE-7001 | appraisal NOBOSS-APPRAISAL-7001
  unrelated Una Unrelated 0000d0007002 (login emp.unrelated@): personal email unrelated.private.7002@example.invalid | phone +971 50 000 7002 | date of birth 1993-11-02
  logins: sysadmin.unlinked@ (sys_admin, no employee) | emp.unrelated@ (employee only) | pol.exec.nogrant@ (CEO for PL, Inventory founder PL, no budget grant)
EOF
for t in auth.users employees user_roles inv_company_grants compensation_details identity_documents employment_contracts goals appraisals leave_requests; do printf '  %s=%s' "$t" "$($P -c "select count(*) from $t")"; done; echo
