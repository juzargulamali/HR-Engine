#!/usr/bin/env bash
# LOCAL SYNTHETIC fixtures for the populated / restricted module checks (module-checks.mjs). ADDITIVE and IDEMPOTENT: it never resets the database.
# Run it on top of `/tmp/reseed.sh` (which seeds project-tracker.sh), or on top of any seed that has the base users, the Inventory stock and the tracker projects.
# Refuses unless the database is hr_local_stack on 127.0.0.1. Every name, number and amount is fictional ("Fictional ..."); no real person, client or figure.
# Sections (each can be skipped with SKIP=finance,people,...): finance, hours, claims, inventory, hr, sales.
# Usage: bash os-shell-checks/seed/populated-modules.sh
set -euo pipefail
export PGPASSWORD="${PGPASSWORD:-postgres}"
P="psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq"
GUARD=$($P -c "select current_database() || '@' || coalesce(host(inet_server_addr()), 'local-socket')" 2>/dev/null || true)
case "$GUARD" in hr_local_stack@127.0.0.1|hr_local_stack@::1|hr_local_stack@local-socket) ;; *) echo "REFUSED: this seed is for the local database hr_local_stack on 127.0.0.1 only (got '${GUARD:-no connection}')" >&2; exit 2;; esac
SKIP=",${SKIP:-},"; run() { case "$SKIP" in *",$1,"*) echo "skip $1"; return 1;; esac; return 0; }
AE=00000000-0000-4000-8000-00000000a001; PL=00000000-0000-4000-8000-00000000a002; U=00000000-0000-4000-8000
as() { $P <<SQL | tail -1
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"$U-0000000000a$1","role":"authenticated"}', true);
$2;
commit;
SQL
}
pid() { $P -c "select id from proj_projects where name like '$1%' limit 1"; }
EXPO=$(pid "Fictional Heritage Expo"); KIOSK=$(pid "Fictional Mall Kiosks"); SUP=$(pid "Supply and install")
[ -n "$EXPO" ] && [ -n "$KIOSK" ] && [ -n "$SUP" ] || { echo "the project-tracker fixtures are missing (run /tmp/reseed.sh first)" >&2; exit 1; }

# ---------------------------------------------------------------- finance: three budgets in three states (the same grants seed/budget.sh writes)
if run finance; then
  $P -c "insert into pbx_company_grants (user_id, company_id, capabilities, note) select * from (values
    ('$U-0000000000a1'::uuid,'$AE'::uuid,'{finance,manage_access}'::text[],'local seed: Finance 1'),
    ('$U-0000000000a8'::uuid,'$AE'::uuid,'{finance}'::text[],'local seed: Finance 2'),
    ('$U-0000000000a3'::uuid,'$AE'::uuid,'{view}'::text[],'local seed: read-only'),
    ('$U-0000000000a6'::uuid,'$AE'::uuid,'{executive_approver}'::text[],'local seed: CEO/CTO approver')) v
    where not exists (select 1 from pbx_company_grants g where g.user_id=v.column1 and g.company_id=v.column2 and g.revoked_at is null)" 2>&1 | head -3 || true
  CAT() { $P -c "select id from pbx_categories where key='$1' and company_id is null"; }
  mkbudget() { # mkbudget <project> <rows-json> ; prints "BUD VER RV"
    local PRJ="$1" ROWS="$2" BUD VER RV
    BUD=$($P -c "select id from pbx_budgets where project_id='$PRJ' limit 1")
    if [ -z "$BUD" ]; then
      BUD=$(as 4 "select pbx_create_budget('$PRJ', 'AED')")
      VER=$($P -c "select id from pbx_budget_versions where budget_id='$BUD'")
      RV=$(as 4 "select pbx_save_budget_draft('$VER', $($P -c "select row_version from pbx_budget_versions where id='$VER'"), '{\"people\":[\"$U-0000000000a4\",\"$U-0000000000a2\"],\"note\":\"Fictional set-up\"}'::jsonb, '$ROWS'::jsonb)")
      echo "$BUD $VER $RV"
    else echo "exists"; fi
  }
  # 1. Expo: LARGE amounts, approved, funding recorded (one a refund of an advance if the function allows), actuals saved as a draft with both under- and over-spend
  R1="[{\"category_id\":\"$(CAT food)\",\"description\":\"Fictional crew meals for the whole heritage expo run, covering every shift of build, show days and strike\",\"activity\":\"setup\",\"basis\":\"per_person_day\",\"people\":\"40\",\"days\":\"30\",\"rate\":\"1250\"},
       {\"category_id\":\"$(CAT transport)\",\"description\":\"Fictional long-haul freight of the display hardware · شحن المعدات الثقيلة إلى موقع المعرض\",\"basis\":\"per_trip\",\"qty\":\"12\",\"rate\":\"185000\"},
       {\"category_id\":\"$(CAT logistics)\",\"description\":\"Fictional specialist crane hire\",\"activity\":\"dismantling\",\"basis\":\"fixed\",\"fixed\":\"2750000\"},
       {\"category_id\":\"$(CAT transport)\",\"description\":\"Fictional fuel\",\"basis\":\"per_km\",\"qty\":\"1500\",\"rate\":\"0.75\"}]"
  OUT=$(mkbudget "$EXPO" "$R1")
  if [ "$OUT" != "exists" ]; then set -- $OUT; BUD=$1; VER=$2; RV=$3
    as 4 "select pbx_submit_budget('$VER', $RV, gen_random_uuid())" >/dev/null
    as 1 "select pbx_decide_budget('$VER', 'approve')" >/dev/null 2>&1 || as 6 "select pbx_decide_budget('$VER', 'approve')" >/dev/null
    as 1 "select pbx_record_funding('$BUD', '$U-0000000000a4', current_date, 1500000, 'cash', null, 'FICT-PV-1', 'Fictional advance', gen_random_uuid())" >/dev/null
    as 1 "select pbx_record_funding('$BUD', '$U-0000000000a4', current_date, 25000, 'pluto', null, null, 'Fictional card limit', gen_random_uuid())" >/dev/null
    SUB=$(as 4 "select pbx_start_actuals('$BUD')")
    ARV=$($P -c "select row_version from pbx_actual_submissions where id='$SUB'")
    LINES=$($P -c "select json_agg(json_build_object('budget_row_id', id, 'actual_amount', (case when sort_no=1 then '1100000' when sort_no=2 then '2400000' when sort_no=3 then '2750000' else '1200' end), 'paid_via', 'company_card') order by sort_no) from pbx_budget_rows where version_id='$VER'")
    as 4 "select pbx_save_actuals_draft('$SUB', $ARV, '{\"complete_confirmed\": false}'::jsonb, '$LINES'::jsonb)" >/dev/null
  fi
  # 2. Kiosks: a DRAFT (editable by the Project Manager, read-only for the viewer)
  R2="[{\"category_id\":\"$(CAT food)\",\"description\":\"Fictional lunch\",\"basis\":\"per_person_day\",\"people\":\"3\",\"days\":\"2\",\"rate\":\"60\"},{\"category_id\":\"$(CAT transport)\",\"description\":\"Fictional petrol\",\"basis\":\"per_km\",\"qty\":\"60\",\"rate\":\"0.5\"}]"
  mkbudget "$KIOSK" "$R2" >/dev/null
  # 3. Supply and install: SUBMITTED (waiting for the approver), small amounts
  R3="[{\"category_id\":\"$(CAT logistics)\",\"description\":\"Fictional truck\",\"basis\":\"per_trip\",\"qty\":\"3\",\"rate\":\"350\"}]"
  OUT=$(mkbudget "$SUP" "$R3"); if [ "$OUT" != "exists" ]; then set -- $OUT; as 4 "select pbx_submit_budget('$2', $3, gen_random_uuid())" >/dev/null; fi
  echo "finance fixtures: $($P -c "select count(*) from pbx_budgets") budgets"
fi

# deterministic ids so a second run changes nothing
fid() { printf '00000000-0000-4000-8000-0000d%07d' "$1"; }
E() { echo "$U-0000000000e$1"; }
submit() { # submit <entity_type> <entity_id> <user-suffix> <table> : mark submitted and route it, exactly as the app does (status, then create_initial_approval as the owner)
  $P -c "update $4 set status='submitted' where id='$2' and status='draft'" >/dev/null
  as "$3" "select create_initial_approval('$1', '$2')" >/dev/null
}
decide() { # decide <entity_type> <entity_id> <approved|rejected> <table>: record the decision the way a decided record looks (status and every step of its approval)
  $P -c "update $4 set status='$3', decided_at=now() where id='$2' and status='submitted'" -c "update approvals set decision='$3', decided_at=now() where entity_type='$1' and entity_id='$2' and decision='pending'" >/dev/null
}

# ---------------------------------------------------------------- hours: My Timesheets (Eve = emp@, Max = mgr@) with real Hours totals, one waiting on Max, one approved, one rejected, one draft
if run hours; then
  MON=$(date -d "monday this week" +%F)
  # timesheet entries point at the timesheet cost-code table `projects` (not the Projects module): three fictional codes
  $P -c "insert into projects (id, company_id, code, name, client_name) values
    ('$(fid 11)','$AE','FICT-EXPO','Fictional Heritage Expo','Fictional Heritage Authority'),
    ('$(fid 12)','$AE','FICT-KIOSK','Fictional Mall Kiosks','Fictional Mall Group'),
    ('$(fid 13)','$AE','FICT-SUP','Fictional Supply and install','Fictional Reception Ltd') on conflict (id) do nothing" >/dev/null
  TX=$(fid 11); TK=$(fid 12); TS=$(fid 13)
  ts() { # ts <n> <employee-no> <weeks-back>
    local id ps pe; id=$(fid "$1"); ps=$(date -d "$MON -$(( $3 * 7 )) days" +%F); pe=$(date -d "$ps +6 days" +%F)
    $P -c "insert into timesheets (id, employee_id, period_start, period_end, status) values ('$id', '$(E $2)', '$ps', '$pe', 'draft') on conflict (id) do nothing" >/dev/null
    echo "$id"
  }
  ent() { # ent <timesheet-id> <day-offset-from-period-start> <hours> <billable> <project-or-null> <text> <n>
    local ps; ps=$($P -c "select period_start from timesheets where id='$1'")
    $P -c "insert into timesheet_entries (id, timesheet_id, work_date, project_id, task_description, hours, is_billable) values ('$(fid $7)', '$1', '$ps'::date + $2, ${5:-null}, '$6', $3, $4) on conflict (id) do nothing" >/dev/null
  }
  T1=$(ts 101 5 0)
  ent $T1 0 8 true "'$TX'" "Fictional installation planning" 1101; ent $T1 1 7.5 true "'$TX'" "Fictional Arabic content review · مراجعة المحتوى العربي للمعرض التراثي مع فريق التصميم، ملاحظات طويلة جداً لاختبار التفاف النص" 1102
  ent $T1 2 6.25 false null "Fictional internal training" 1103; ent $T1 3 0.5 false null "Fictional admin" 1104
  T2=$(ts 102 5 1)
  for d in 0 1 2 3 4; do ent $T2 $d 8 true "'$TK'" "Fictional kiosk build, day $d" $((1200+d)); done; ent $T2 5 3.75 false null "Fictional weekend standby" 1205
  submit timesheet "$T2" 5 timesheets
  T3=$(ts 103 5 2)
  for d in 0 1 2 3; do ent $T3 $d 9.5 true "'$TS'" "Fictional wall display install, day $d" $((1300+d)); done
  submit timesheet "$T3" 5 timesheets
  decide timesheet "$T3" approved timesheets
  T4=$(ts 104 5 3)
  for d in 0 1 2; do ent $T4 $d 12 false null "Fictional long shift, day $d" $((1400+d)); done
  submit timesheet "$T4" 5 timesheets
  decide timesheet "$T4" rejected timesheets
  # Max's own (waits for the founder) and Leo's (waits for Max: shows on the manager's Approvals)
  T5=$(ts 105 4 1); ent $T5 0 8 true "'$TX'" "Fictional site walk" 1501; ent $T5 1 8 true "'$TX'" "Fictional supplier meeting" 1502; submit timesheet "$T5" 4 timesheets
  T6=$(ts 106 7 1); ent $T6 0 7 true "'$TX'" "Fictional shader review" 1601; ent $T6 1 6.5 true "'$TX'" "Fictional shader fixes" 1602; submit timesheet "$T6" 7 timesheets
  echo "hours fixtures: $($P -c "select count(*) from timesheets") timesheets"
fi

# ---------------------------------------------------------------- claims: My Reimbursements with an Amount column (small, decimal, very large), a draft, a submitted one, an approved and a rejected one
if run claims; then
  claim() { # claim <n> <employee-no> <days-ago> <currency>
    $P -c "insert into reimbursement_claims (id, employee_id, claim_date, currency, status) values ('$(fid $1)', '$(E $2)', current_date - $3, '$4', 'draft') on conflict (id) do nothing" >/dev/null; fid "$1"
  }
  cline() { # cline <n> <claim> <line_no> <days-ago> <category> <amount> <description>
    $P -c "insert into reimbursement_claim_lines (id, claim_id, line_no, expense_date, category, amount, description) values ('$(fid $1)', '$2', $3, current_date - $4, '$5', $6, '$7') on conflict (id) do nothing" >/dev/null
  }
  C1=$(claim 201 5 2 AED); cline 2011 $C1 1 2 travel 45.50 "Fictional taxi to the venue"; cline 2012 $C1 2 2 meals 118.25 "Fictional client lunch · غداء مع العميل في المعرض"
  C2=$(claim 202 5 12 AED); cline 2021 $C2 1 12 equipment 1999.99 "Fictional replacement cables"; cline 2022 $C2 2 12 travel 12.00 "Fictional parking"; submit reimbursement_claim "$C2" 5 reimbursement_claims
  C3=$(claim 203 5 30 AED); cline 2031 $C3 1 30 accommodation 4350.00 "Fictional hotel, three nights"; submit reimbursement_claim "$C3" 5 reimbursement_claims
  decide reimbursement_claim "$C3" approved reimbursement_claims
  C4=$(claim 204 5 45 AED); cline 2041 $C4 1 45 other 1250000.00 "Fictional very large equipment purchase to test number wrapping"; submit reimbursement_claim "$C4" 5 reimbursement_claims
  decide reimbursement_claim "$C4" rejected reimbursement_claims
  C5=$(claim 205 4 3 AED); cline 2051 $C5 1 3 travel 310.40 "Fictional mileage"; submit reimbursement_claim "$C5" 4 reimbursement_claims
  C6=$(claim 206 7 4 AED); cline 2061 $C6 1 4 meals 87.00 "Fictional team dinner"; submit reimbursement_claim "$C6" 7 reimbursement_claims
  echo "claims fixtures: $($P -c "select count(*) from reimbursement_claims") claims"
fi

once() { # once <transaction-key> <user-suffix> <sql>: run an Inventory movement only if its key was never used (the dates in its arguments move with the clock)
  if [ "$($P -c "select count(*) from inv_idempotency where idem_key='$1'")" = 0 ]; then as "$2" "$3" >/dev/null; fi
}

# ---------------------------------------------------------------- inventory: a large count, a long bilingual item, costs, a unit with an employee, a project dispatch with a part-return, a transfer in transit, a submitted request
# Costs are written to inv_costs directly (the ledger functions take no cost); the SENTINEL amounts 4321.55 / 98765.43 appear ONLY to a person with the founder or view_costs right,
# so module-checks.mjs can prove their absence for hr1@ (warehouse operator, no cost right).
if run inventory; then
  DXB=$($P -c "select id from inv_locations where code='DXB' and company_id='$AE'"); RUH=$($P -c "select id from inv_locations where code='RUH' and company_id='$AE'")
  BIN_A=$($P -c "select id from inv_bins where code='A-01' and location_id='$DXB'")
  itemid() { $P -c "select id from inv_items where company_id='$AE' and name='$1' limit 1"; }
  LEDM=$(itemid 'Fictional LED module 500 x 500 mm'); LONG=$(itemid 'Fictional interactive projection mapping controller · وحدة التحكم في العرض التفاعلي')
  C_DISP=$($P -c "select id from inv_categories where company_id='$AE' and name='Display technology'")
  if [ -z "$LEDM" ]; then LEDM=$(as 3 "select inv_save_item('$AE', null, '{\"name\":\"Fictional LED module 500 x 500 mm\",\"category_id\":\"$C_DISP\",\"tracking\":\"quantity\",\"model\":\"FLM-500\",\"status\":\"active\"}'::jsonb)"); fi
  if [ -z "$LONG" ]; then LONG=$(as 3 "select inv_save_item('$AE', null, '{\"name\":\"Fictional interactive projection mapping controller · وحدة التحكم في العرض التفاعلي\",\"category_id\":\"$C_DISP\",\"tracking\":\"individual\",\"model\":\"FIPMC-LONG-NAME-2026\",\"specification\":\"Fictional long specification text that should wrap on a phone without sideways scrolling · مواصفات طويلة جداً\",\"status\":\"active\"}'::jsonb)"); fi
  once fict-pop-recv-led 1 "select inv_receive_stock('$AE', '$DXB', 'fict-pop-recv-led', '[{\"item_id\":\"$LEDM\",\"qty\":25000,\"bin_id\":\"$BIN_A\"}]'::jsonb)"
  once fict-pop-recv-long 1 "select inv_receive_stock('$AE', '$DXB', 'fict-pop-recv-long', '[{\"item_id\":\"$LONG\",\"serials\":[\"FIPMC-SN-0001\",\"FIPMC-SN-0002\"],\"bin_id\":\"$BIN_A\"}]'::jsonb)"
  # Riyadh holds stock too (received by the founder)
  HDMI=$(itemid 'HDMI cable'); SEND=$(itemid 'Sending card')
  once fict-pop-recv-ruh 3 "select inv_receive_stock('$AE', '$RUH', 'fict-pop-recv-ruh', '[{\"item_id\":\"$HDMI\",\"qty\":8},{\"item_id\":\"$SEND\",\"qty\":4}]'::jsonb)"
  # costs (sentinels)
  UL=$($P -c "select id from inv_units where serial_number='LAP-SN-001' limit 1"); UH=$($P -c "select id from inv_units where item_id=(select id from inv_items where name='Holofan 75 cm') limit 1")
  $P -c "insert into inv_costs (id, company_id, item_id, unit_id, purchase_date, unit_cost, currency, note) values
      ('$(fid 3001)', '$AE', (select item_id from inv_units where id='$UL'), '$UL', current_date - 20, 98765.43, 'AED', 'Fictional purchase cost'),
      ('$(fid 3002)', '$AE', (select item_id from inv_units where id='$UH'), '$UH', current_date - 90, 4321.55, 'AED', 'Fictional purchase cost')
      on conflict (id) do nothing" >/dev/null
  # a laptop issued to Eve (shows on My equipment and Equipment held by people), a laptop and HDMI dispatched to the Expo project, then a part return
  L2=$($P -c "select id from inv_units where serial_number='LAP-SN-002' limit 1"); L3=$($P -c "select id from inv_units where serial_number='LAP-SN-003' limit 1")
  once fict-pop-issue-1 1 "select inv_issue_to_employee('$AE', '$DXB', '$(E 5)', 'fict-pop-issue-1', '[{\"unit_id\":\"$L2\"}]'::jsonb, now() + interval '5 days', 'Fictional loan')"
  once fict-pop-disp-1 1 "select inv_dispatch_to_project('$AE', '$DXB', '$EXPO', 'fict-pop-disp-1', '[{\"unit_id\":\"$L3\"},{\"item_id\":\"$HDMI\",\"qty\":5}]'::jsonb, null, now() + interval '3 days', 'Fictional expo kit')"
  once fict-pop-ret-1 1 "select inv_return_from_project('$AE', '$DXB', '$EXPO', 'fict-pop-ret-1', '[{\"item_id\":\"$HDMI\",\"qty\":2,\"condition\":\"good\"}]'::jsonb, 'Fictional part return')"
  # a transfer in transit Dubai -> Riyadh
  once fict-pop-xfer-1 1 "select inv_transfer_dispatch('$AE', '$DXB', '$RUH', 'fict-pop-xfer-1', '[{\"item_id\":\"$SEND\",\"qty\":6}]'::jsonb, now() + interval '2 days', 'Fictional courier', 'FICT-WB-1', 'Fictional transfer')"
  # a SUBMITTED request with a long bilingual title, quantities and a shortage
  RQ=$($P -c "select id from inv_requests where title like 'Fictional gallery kit%' limit 1")
  if [ -z "$RQ" ]; then
    RQ=$(as 4 "select inv_create_request('project', '$KIOSK', null, 'Fictional gallery kit · مجموعة المعرض الكاملة', jsonb_build_object('dispatch', to_char(now() + interval '4 days','YYYY-MM-DD\"T\"HH24:MI'), 'return_due', to_char(now() + interval '9 days','YYYY-MM-DD\"T\"HH24:MI')), 'Asia/Dubai', null, null, null)")
    as 4 "select inv_add_request_line('$RQ', '$LEDM', 12000, null, null)" >/dev/null
    as 4 "select inv_add_request_line('$RQ', '$LONG', 3, null, null)" >/dev/null
    as 4 "select inv_add_request_line('$RQ', '$HDMI', 4, null, null)" >/dev/null
    as 4 "select inv_submit_request('$RQ', null)" >/dev/null
  fi
  echo "inventory fixtures: $($P -c "select count(*) from inv_movements") movements, request $RQ"
fi

# ---------------------------------------------------------------- hr: leave policy and balances, a long-named employee with pay, contract and passport, leave requests, a performance cycle with an appraisal and goals, a payroll run, an onboarding plan
# SENTINELS (appear only to people allowed to read pay): 77777.77 AED (Fictional Long-Named employee), 12345.67 AED (Eve), 55555.55 PLN (Pola, other company).
if run hr; then
  LEAVEPOL=$(fid 5001)
  $P -c "insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at) values
      ('$LEAVEPOL', 'AE', 'leave_rules', 90, '2020-01-01', 'active', '{}'::jsonb, '$U-0000000000a2', '$U-0000000000a3', now()) on conflict (id) do nothing" >/dev/null
  $P -c "insert into policy_leave_types (id, policy_version_id, leave_type_code, name, accrual_method) values
      ('$(fid 5011)', '$LEAVEPOL', 'annual', 'Annual leave', 'monthly_accrual'), ('$(fid 5012)', '$LEAVEPOL', 'sick', 'Sick leave', 'monthly_accrual') on conflict (id) do nothing" >/dev/null
  LONGEMP=$(fid 6001); HRU=$U-0000000000a2
  $P -c "insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title, manager_id) values
      ('$LONGEMP', 'FICT-9001', '$AE', 'AE', 'Fictionaleddine-Alexandrovich', 'Bilingual-Longname · الاسم الطويل جداً للاختبار', current_date - 400, 'Fictional Senior Interactive Experience Programme Delivery Lead · قائد برنامج تقديم التجارب التفاعلية', '$(E 4)') on conflict (id) do nothing" >/dev/null
  $P -c "insert into employment_contracts (id, employee_id, contract_type, start_date, is_current, version_no, created_by) values
      ('$(fid 6101)', '$LONGEMP', 'permanent', current_date - 400, true, 1, '$HRU'), ('$(fid 6102)', '$(E 5)', 'permanent', '2024-01-01', true, 1, '$HRU') on conflict (id) do nothing" >/dev/null
  $P -c "insert into identity_documents (id, employee_id, document_type, document_number, issuing_country, issue_date, expiry_date, created_by) values
      ('$(fid 6201)', '$LONGEMP', 'passport', 'FICT-PASS-7771', 'AE', current_date - 800, current_date + 900, '$HRU') on conflict (id) do nothing" >/dev/null
  $P -c "insert into compensation_details (id, employee_id, effective_from, base_salary, allowances, currency, is_current, created_by) values
      ('$(fid 6301)', '$LONGEMP', current_date - 400, 77777.77, '{\"housing\": 1500, \"transport\": 500}', 'AED', true, '$HRU'),
      ('$(fid 6302)', '$(E 5)', '2024-01-01', 12345.67, '{}', 'AED', true, '$HRU'),
      ('$(fid 6303)', '$(E 9)', '2024-01-01', 55555.55, '{}', 'PLN', true, '$U-0000000000a8') on conflict (id) do nothing" >/dev/null
  # leave balances (accrual) and requests (approved, waiting on Max, rejected)
  for e in 5 4 7; do for t in annual sick; do
    $P -c "insert into leave_ledger (id, employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by, idempotency_key) values ('$(fid $((7000 + e * 10 + $( [ $t = annual ] && echo 1 || echo 2 ))))', '$(E $e)', '$t', current_date - 30, 'accrual', $( [ $t = annual ] && echo 21 || echo 10 ), '$HRU', 'fict-pop-accrual-$e-$t') on conflict do nothing" >/dev/null
  done; done
  lr() { $P -c "insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, reason, status) values ('$(fid $1)', '$(E $2)', '$3', current_date + $4, current_date + $5, $6, '$7', 'draft') on conflict (id) do nothing" >/dev/null; fid "$1"; }
  L1=$(lr 8001 5 annual 20 24 5 "Fictional family trip · رحلة عائلية طويلة مع تفاصيل كثيرة لاختبار التفاف النص في الحقل"); submit leave_request "$L1" 5 leave_requests
  L2=$(lr 8002 5 sick -10 -9 2 "Fictional flu"); submit leave_request "$L2" 5 leave_requests; decide leave_request "$L2" approved leave_requests
  L3=$(lr 8003 5 annual -40 -39 2 "Fictional long weekend"); submit leave_request "$L3" 5 leave_requests; decide leave_request "$L3" rejected leave_requests
  L4=$(lr 8004 7 annual 3 4 2 "Fictional errand"); submit leave_request "$L4" 7 leave_requests
  # performance: a cycle, an appraisal of Eve by Max, goals
  CYC=$(fid 9001)
  $P -c "insert into performance_cycles (id, company_id, name, period_start, period_end, status) values ('$CYC', '$AE', 'Fictional half-year review · مراجعة الأداء النصفية', current_date - 120, current_date + 60, 'open') on conflict (id) do nothing" >/dev/null
  $P -c "insert into appraisals (id, employee_id, cycle_id, appraiser_id, overall_rating, strengths, areas_for_improvement, status, quality_of_work_rating, productivity_rating, initiative_rating, teamwork_rating, punctuality_rating) values
      ('$(fid 9101)', '$(E 5)', '$CYC', '$U-0000000000a4', 4, 'Fictional strengths: careful, calm under deadline pressure.', 'Fictional area: delegate earlier.', 'submitted', 4, 4, 5, 4, 5) on conflict (id) do nothing" >/dev/null 2>&1 || echo "  (appraisal columns differ; skipped)"
  $P -c "insert into goals (id, employee_id, cycle_id, title, description, weight_percent, target_date, status) values
      ('$(fid 9201)', '$(E 5)', '$CYC', 'Fictional goal: ship the kiosk content pack', 'Fictional description', 60, current_date + 30, 'in_progress'),
      ('$(fid 9202)', '$(E 5)', '$CYC', 'Fictional goal: document the install checklist', null, 40, current_date + 45, 'in_progress') on conflict (id) do nothing" >/dev/null 2>&1 || echo "  (goals skipped)"
  # payroll: a draft run for this month with lines (the sentinel salary)
  RUN=$(fid 9301)
  $P -c "insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('$RUN', '$AE', extract(month from current_date)::int, extract(year from current_date)::int, 'draft', '$HRU') on conflict (id) do nothing" >/dev/null 2>&1 || echo "  (payroll run exists for the period; skipped)"
  $P -c "insert into payroll_export_lines (id, run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values
      ('$(fid 9311)', '$RUN', '$LONGEMP', 'basic_salary', 77777.77, 'AED', 'Fictional basic salary', false, '$HRU'),
      ('$(fid 9312)', '$RUN', '$(E 5)', 'basic_salary', 12345.67, 'AED', 'Fictional basic salary', false, '$HRU') on conflict (id) do nothing" >/dev/null 2>&1 || echo "  (payroll lines skipped)"
  # onboarding: the long-named employee has a prepared plan (not yet invited)
  $P -c "insert into employee_onboarding_plans (id, employee_id, company_id, invite_email, hr_roles, module_grants, prepared_by) values ('$(fid 9401)', '$LONGEMP', '$AE', 'fictional.newhire@example.invalid', '[]'::jsonb, '[]'::jsonb, '$HRU') on conflict do nothing" >/dev/null 2>&1 || echo "  (onboarding plan skipped)"
  echo "hr fixtures: $($P -c "select count(*) from employees") employees, $($P -c "select count(*) from leave_requests") leave requests"
fi

# ---------------------------------------------------------------- sales: enquiries in every board lane (long bilingual names and a very large value), an estimate with sections and lines (BOQ), clients with long names
if run sales; then
  ORG=$($P -c "select id from crm_organisations where name='Orbit Motors' limit 1")
  LONGORG=$($P -c "select id from crm_organisations where name like 'Fictional Heritage%' limit 1")
  if [ -z "$LONGORG" ]; then LONGORG=$(as 5 "select crm_create_organisation('Fictional Heritage Experiences and Interactive Exhibition Contractors Company LLC · شركة التراث للتجارب التفاعلية والمعارض المحدودة المسؤولية', 'client', 'Abu Dhabi')"); fi
  opp() { # opp <title> <value> <currency>; prints the id (created once per title)
    local id; id=$($P -c "select id from crm_opportunities where title='$1' limit 1")
    if [ -z "$id" ]; then id=$(as 5 "select crm_create_opportunity(p_company_id => '$AE', p_title => '$1', p_source => 'direct_client', p_next_title => 'Fictional follow-up call', p_next_due => now() + interval '3 days', p_client_org_id => '$LONGORG', p_currency => '$3', p_value => $2, p_location => 'Fictional Expo Hall 3 · قاعة المعارض', p_scope => 'Fictional scope: an interactive LED floor, sensors and a content pack; long enough to wrap on a phone · نطاق العمل التفاعلي الكامل')"); fi
    echo "$id"
  }
  mv() { as 5 "select crm_move_stage('$1', '$2')" >/dev/null 2>&1 || true; }
  O1=$(opp "Fictional new enquiry for an immersive heritage gallery with a very long English and Arabic title · استفسار جديد عن معرض تراثي غامر" 18500000 AED)
  O2=$(opp "Fictional qualified museum wall" 640000 AED); mv "$O2" qualified
  O3=$(opp "Fictional proposal in preparation" 920000 USD); mv "$O3" qualified; mv "$O3" proposal_prep
  O4=$(opp "Fictional estimate sent hotel lobby" 415000.5 AED); mv "$O4" qualified; mv "$O4" proposal_prep
  O5=$(opp "Fictional negotiation atrium" 2750000 AED); mv "$O5" qualified; mv "$O5" proposal_prep
  zq() { as 5 "select crm_save_zoho_reference('$1', '{\"quote_ref\":\"FICT-ZQ-$2\",\"quote_sent_on\":\"$(date +%F)\"}'::jsonb)" >/dev/null 2>&1 || echo "  (zoho reference not saved for $1)"; }
  zq "$O5" 1001; mv "$O5" quote_sent; mv "$O5" negotiation
  O6=$(opp "Fictional quote sent shopping mall launch" 1320000 AED); mv "$O6" qualified; mv "$O6" proposal_prep; zq "$O6" 1002; mv "$O6" quote_sent
  O7=$(opp "Fictional enquiry on hold for the client budget" 300000 AED)
  as 5 "select crm_hold_opportunity('$O7', 'Fictional client budget not yet approved', current_date + 30)" >/dev/null 2>&1 || echo "  (hold not applied)"
  O8=$(opp "Fictional lost enquiry" 150000 AED)
  as 5 "select crm_mark_lost('$O8', 'Fictional: the client chose another supplier')" >/dev/null 2>&1 || echo "  (lost not applied)"
  # an estimate (BOQ) on O4: two sections, long descriptions, a very large line
  if [ "$($P -c "select count(*) from crm_proposals where opportunity_id='$O4'" 2>/dev/null || echo 0)" = 0 ]; then
    Q=$(as 5 "select crm_quote_create('$O4')" 2>&1) || Q=""
    case "$Q" in [0-9a-f]*-*) 
      S1=$(as 5 "select crm_quote_save_section('$Q', null, 'Fabrication · التصنيع')")
      S2=$(as 5 "select crm_quote_save_section('$Q', null, 'Installation and a very long section name that must wrap rather than push the page sideways · التركيب')")
      as 5 "select crm_quote_save_line('$Q', null, '$S1', '{\"description\":\"Fictional LED floor tiles, interactive, 6 x 4 m, with a long bilingual description to test wrapping · بلاط أرضية تفاعلي\",\"unit\":\"m2\",\"quantity\":\"24\",\"unit_price\":\"12500.50\"}'::jsonb)" >/dev/null
      as 5 "select crm_quote_save_line('$Q', null, '$S1', '{\"description\":\"Fictional large custom steel frame\",\"unit\":\"lot\",\"quantity\":\"1\",\"unit_price\":\"1250000\"}'::jsonb)" >/dev/null
      as 5 "select crm_quote_save_line('$Q', null, '$S2', '{\"description\":\"Fictional installation crew\",\"unit\":\"day\",\"quantity\":\"12\",\"unit_price\":\"3300\"}'::jsonb)" >/dev/null ;;
      *) echo "  (estimate not created: $Q)" ;;
    esac
  fi
  echo "sales fixtures: $($P -c "select count(*) from crm_opportunities") enquiries; stages: $($P -c "select string_agg(distinct stage, ',') from crm_opportunities")"
fi
echo "populated fixtures done"
