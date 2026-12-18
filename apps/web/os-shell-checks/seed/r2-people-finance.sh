#!/usr/bin/env bash
# LOCAL throwaway database only (fictional data). Fresh database + two Finance users (fin1@, fin2@) + current compensation for three employees,
# so a payroll run can be generated, submitted, approved by Finance then the CEO, and marked sent. Usage: LOCAL_DB_NAME=<name> seed/r2-people-finance.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$HERE/../stack.sh" reset
export PGPASSWORD=postgres; P="psql -h 127.0.0.1 -U postgres -d ${LOCAL_DB_NAME:-hr_local_stack} -v ON_ERROR_STOP=1 -Atq"
CO=00000000-0000-4000-8000-00000000a001; U=00000000-0000-4000-8000
$P <<SQL
insert into auth.users (id, email) values ('$U-0000000000b1', 'fin1@e2e.local'), ('$U-0000000000b2', 'fin2@e2e.local');
insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
  ('$U-0000000000f1', '$U-0000000000b1', 'F-1', '$CO', 'AE', 'Fiona', 'Finance', '2024-01-01'),
  ('$U-0000000000f2', '$U-0000000000b2', 'F-2', '$CO', 'AE', 'Faris', 'Finance', '2024-01-01');
insert into user_roles (user_id, role, company_id) values ('$U-0000000000b1', 'finance', '$CO'), ('$U-0000000000b2', 'finance', '$CO');
insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values
  ('$U-0000000000e4', '2024-01-01', 7000, '{}', 'AED', '$U-0000000000b1'),
  ('$U-0000000000e5', '2024-01-01', 6000, '{}', 'AED', '$U-0000000000b1'),
  ('$U-0000000000e7', '2024-01-01', 5000, '{}', 'AED', '$U-0000000000b1');
SQL
echo "r2 people-finance fixture ready"
