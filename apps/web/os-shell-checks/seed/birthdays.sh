#!/usr/bin/env bash
# LOCAL SYNTHETIC birthday dates for "Birthdays today" (round 3). ADDITIVE and IDEMPOTENT; re-run it any day: dates are relative to today's business date. Refuses unless the database is hr_local_stack on 127.0.0.1.
# Run AFTER /tmp/reseed.sh, seed/populated-modules.sh and seed/boundary-fixtures.sh. Fictional people only; the birth YEAR is invented (1990 / 1985) and never shown anywhere.
#   today:    Eve Employee (AE, ordinary), Una Unrelated (AE), Leo Lead (AE, reports to the manager), Pola Pracownik (PL), Piotr Prezes-Nogrant (PL executive, country-scoped CEO)
#   tomorrow: Noor Noboss (AE)         yesterday: Max Manager (AE)         no date of birth: Hana, Hugo, Cleo, Sam, Piotr Prezes
#   Tom Gone: terminated AE employee whose birthday is today (must never be announced)  | Tia Gone: terminated, birthday TOMORROW (must never appear on the advance card)
#   Saudi: Sami Saudi (celebrates today, no login), Salma Saudi (sa.worker@, ordinary Saudi viewer), Cyrus Cto (cto.sa@, CTO scoped to country SA)
#   Second UAE company ("Enginious Local AE Two", same country, different company): Olga Other (celebrates today, no login), Otto Other (other.co@, ordinary viewer), Lena Lonely (lonely@, Polish employee of that company, nobody else there celebrates)
#   ceo.global@ (CEO, no scope, NO employee record), ceo.revoked@ (Rhea Revoked: employee whose CEO role was revoked, so only the local notice applies)
#   Leap-day fixtures with a valid leap-year birth date: Lea Leap (AE, 2000-02-29), Luca Leap (PL, 2004-02-29): never announced today; the database tests cover 28/29 February with a fixed clock.
# After seeding, the script VERIFIES the rows it created or changed (it stops with a non-zero exit when a required row, a date or a role is missing); nothing is silently skipped.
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

# ---- extra people for the audience matrix (all fictional; idempotent)
U=00000000-0000-4000-8000-0000d009; CO2=00000000-0000-4000-8000-00000000a003; PL=00000000-0000-4000-8000-00000000a002
$P -c "insert into companies (id, legal_name, country_code, default_currency) values ('$CO2', 'Enginious Local AE Two', 'AE', 'AED') on conflict (id) do nothing"
$P -c "insert into auth.users (id, email) values ('${U}0001','sa.worker@e2e.local'), ('${U}0002','cto.sa@e2e.local'), ('${U}0003','other.co@e2e.local'), ('${U}0004','lonely@e2e.local'), ('${U}0005','ceo.global@e2e.local'), ('${U}0006','ceo.revoked@e2e.local') on conflict (id) do nothing"
emp() { # id user number company country first last dob-sql status term
  $P -c "insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title, date_of_birth, employment_status, termination_date) values ('$1', $2, '$3', '$4', '$5', '$6', '$7', '2024-02-01', 'Fictional birthday fixture', $8, '${9:-active}', ${10:-null}) on conflict (id) do nothing"; }
emp ${U}1001 null        FICT-BD01 $AE  SA Sami  Saudi     null
emp ${U}1002 "'${U}0001'" FICT-BD02 $AE  SA Salma Saudi     null
emp ${U}1003 "'${U}0002'" FICT-BD03 $AE  SA Cyrus Cto       null
emp ${U}1004 null        FICT-BD04 $CO2 AE Olga  Other     null
emp ${U}1005 "'${U}0003'" FICT-BD05 $CO2 AE Otto  Other     null
emp ${U}1006 "'${U}0004'" FICT-BD06 $CO2 PL Lena  Lonely    null
emp ${U}1007 "'${U}0006'" FICT-BD07 $AE  AE Rhea  Revoked   null
emp ${U}1008 null        FICT-BD08 $AE  AE Lea   Leap      "'2000-02-29'"
emp ${U}1009 null        FICT-BD09 $PL  PL Luca  Leap      "'2004-02-29'"
emp ${U}1010 null        FICT-BD10 $AE  AE Tia   Gone      null terminated "(current_date - 30)"
# the dated ones are re-pointed on every run (the values above only matter on the first insert), so the seed stays correct on any day
set_dob Sami "$(d Asia/Riyadh "0")" Saudi
set_dob Olga "$(d Asia/Dubai "0")" Other
set_dob Tia "$(d Asia/Dubai "1")" Gone
# roles: sa.worker is ordinary; cto.sa is a CTO scoped to Saudi; ceo.global has no scope and no employee; ceo.revoked's CEO role is revoked
$P -c "insert into user_roles (user_id, role, company_id, country_code, revoked_at) select '${U}0002','cto',null,'SA',null where not exists (select 1 from user_roles where user_id='${U}0002' and role='cto')"
$P -c "insert into user_roles (user_id, role, company_id, country_code, revoked_at) select '${U}0005','ceo',null,null,null where not exists (select 1 from user_roles where user_id='${U}0005' and role='ceo')"
$P -c "insert into user_roles (user_id, role, company_id, country_code, revoked_at) select '${U}0006','ceo',null,null,now() where not exists (select 1 from user_roles where user_id='${U}0006' and role='ceo')"
# a terminated employee with a birthday today (never announced). It is inserted with the same columns as the others and its presence is verified below (a missing row stops the script).
$P -c "insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, date_of_birth, employment_status, termination_date) values ('00000000-0000-4000-8000-0000d0008801', null, 'FICT-8801', '$AE', 'AE', 'Tom', 'Gone', '2024-01-01', to_date('1990-' || to_char((now() at time zone 'Asia/Dubai')::date, 'MM-DD'), 'YYYY-MM-DD'), 'terminated', current_date - 30) on conflict (id) do update set date_of_birth = excluded.date_of_birth, employment_status = 'terminated', termination_date = excluded.termination_date"

# ---- VERIFY the seeded rows (stop with a non-zero exit if anything required is missing or wrong)
FAIL=0
chk() { local label="$1" sql="$2" want="$3" got; got=$($P -c "$sql"); if [ "$got" = "$want" ]; then echo "  ok   $label"; else echo "  FAIL $label (expected '$want', got '$got')" >&2; FAIL=1; fi; }
echo "verifying seeded birthday rows:"
chk "Tom Gone exists, terminated, birthday today (never announced)" "select count(*) from employees where first_name='Tom' and last_name='Gone' and employment_status='terminated' and to_char(date_of_birth,'MM-DD') = to_char((now() at time zone 'Asia/Dubai')::date,'MM-DD')" 1
chk "Tia Gone exists, terminated, birthday tomorrow" "select count(*) from employees where first_name='Tia' and last_name='Gone' and employment_status='terminated' and to_char(date_of_birth,'MM-DD') = to_char((now() at time zone 'Asia/Dubai')::date + 1,'MM-DD')" 1
for who in "Eve Employee" "Una Unrelated" "Leo Lead" "Olga Other"; do set -- $who; chk "$who celebrates today (Dubai)" "select count(*) from employees where first_name='$1' and last_name='$2' and employment_status='active' and deleted_at is null and to_char(date_of_birth,'MM-DD') = to_char((now() at time zone 'Asia/Dubai')::date,'MM-DD')" 1; done
chk "Sami Saudi celebrates today (Riyadh)" "select count(*) from employees where first_name='Sami' and to_char(date_of_birth,'MM-DD') = to_char((now() at time zone 'Asia/Riyadh')::date,'MM-DD') and country_code='SA'" 1
for who in "Pola Pracownik" "Piotr Prezes-Nogrant"; do set -- $who; chk "$who celebrates today (Warsaw)" "select count(*) from employees where first_name='$1' and last_name='$2' and country_code='PL' and to_char(date_of_birth,'MM-DD') = to_char((now() at time zone 'Europe/Warsaw')::date,'MM-DD')" 1; done
chk "Noor Noboss celebrates tomorrow" "select count(*) from employees where first_name='Noor' and to_char(date_of_birth,'MM-DD') = to_char((now() at time zone 'Asia/Dubai')::date + 1,'MM-DD')" 1
chk "leap-day fixtures are valid 29 February dates" "select count(*) from employees where last_name='Leap' and to_char(date_of_birth,'MM-DD')='02-29' and extract(year from date_of_birth)::int % 4 = 0" 2
chk "cto.sa holds a CTO role scoped to SA" "select count(*) from user_roles where user_id='${U}0002' and role='cto' and country_code='SA' and revoked_at is null" 1
chk "ceo.global holds an unscoped CEO role and has no employee record" "select (select count(*) from user_roles where user_id='${U}0005' and role='ceo' and company_id is null and country_code is null and revoked_at is null) || '/' || (select count(*) from employees where user_id='${U}0005')" "1/0"
chk "ceo.revoked's CEO role is revoked" "select count(*) from user_roles where user_id='${U}0006' and role='ceo' and revoked_at is not null" 1
chk "the second UAE company exists in the same country" "select count(*) from companies where id='$CO2' and country_code='AE'" 1
chk "expected celebrants today by company and country (UAE one: Eve, Una, Leo, Olga is the other company)" "select string_agg(c, ',' order by c) from (select company_id::text || '/' || country_code || '=' || count(*) as c from employees where employment_status='active' and deleted_at is null and date_of_birth is not null and to_char(date_of_birth,'MM-DD') = to_char((now() at time zone case country_code when 'SA' then 'Asia/Riyadh' when 'PL' then 'Europe/Warsaw' else 'Asia/Dubai' end)::date,'MM-DD') group by company_id, country_code) t" "$AE/AE=3,$AE/SA=1,$PL/PL=2,$CO2/AE=1"
[ "$FAIL" = 0 ] || { echo "birthday seed verification FAILED" >&2; exit 1; }
echo "birthdays seeded and verified for $($P -c "select (now() at time zone 'Asia/Dubai')::date")"
