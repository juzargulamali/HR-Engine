#!/usr/bin/env bash
# LOCAL SYNTHETIC birthday dates for "Birthdays today" (round 3). ADDITIVE and IDEMPOTENT; re-run it any day: dates are relative to today's business date. Refuses unless the database is hr_local_stack on 127.0.0.1.
# Run AFTER /tmp/reseed.sh, seed/populated-modules.sh and seed/boundary-fixtures.sh. Fictional people only; the birth YEAR is invented (1990 / 1985) and never shown anywhere.
#   today:    Eve Employee (AE, ordinary), Una Unrelated (AE), Leo Lead (AE, reports to the manager), Pola Pracownik (PL), Piotr Prezes-Nogrant (PL executive, country-scoped CEO)
#   tomorrow: Noor Noboss (AE)         yesterday: Max Manager (AE)         no date of birth: Hana, Hugo, Cleo, Sam, Piotr Prezes
#   Tom Gone: terminated AE employee whose birthday is today (must never be announced)
set -euo pipefail
export PGPASSWORD="${PGPASSWORD:-postgres}"
P="psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq"
GUARD=$($P -c "select current_database() || '@' || coalesce(host(inet_server_addr()), 'local-socket')" 2>/dev/null || true)
case "$GUARD" in hr_local_stack@127.0.0.1|hr_local_stack@::1|hr_local_stack@local-socket) ;; *) echo "REFUSED: this seed is for the local database hr_local_stack only (got '$GUARD')" >&2; exit 2;; esac
AE=00000000-0000-4000-8000-00000000a001
d() { echo "(to_char((now() at time zone '$1')::date + ($2), 'YYYY-MM-DD'))"; }   # business date in a time zone, plus an interval
set_dob() { $P -c "update employees set date_of_birth = to_date('1990-' || to_char($2::date, 'MM-DD'), 'YYYY-MM-DD') where first_name = '$1' and last_name = '$3'"; }
set_dob Eve "$(d Asia/Dubai "0")" Employee
set_dob Una "$(d Asia/Dubai "0")" Unrelated
set_dob Leo "$(d Asia/Dubai "0")" Lead
set_dob Noor "$(d Asia/Dubai "1")" Noboss
set_dob Max "$(d Asia/Dubai "-1")" Manager
set_dob Pola "$(d Europe/Warsaw "0")" Pracownik
set_dob Piotr "$(d Europe/Warsaw "0")" Prezes-Nogrant
# private-field markers on Eve (the self and reporting-manager personas): personal email, personal phone (the birth date is the relative date set above)
$P -c "update employees set personal_email='eve.private.5001@example.invalid', phone='+971 50 000 5001' where first_name='Eve' and last_name='Employee'"
# a terminated employee with a birthday today (never announced)
$P -c "insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, date_of_birth, employment_status, termination_date) select '00000000-0000-4000-8000-0000d0008801', null, 'FICT-8801', '$AE', 'AE', 'Tom', 'Gone', '2020-01-01', to_date('1985-' || to_char((now() at time zone 'Asia/Dubai')::date, 'MM-DD'), 'YYYY-MM-DD'), 'terminated', (now() at time zone 'Asia/Dubai')::date - 30 where not exists (select 1 from employees where id = '00000000-0000-4000-8000-0000d0008801')" || echo "(Tom Gone not inserted: column set differs; the unit tests cover a terminated celebrant)"
echo "birthdays seeded for $($P -c "select (now() at time zone 'Asia/Dubai')::date")"
