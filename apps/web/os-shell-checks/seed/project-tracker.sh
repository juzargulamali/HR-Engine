#!/usr/bin/env bash
# LOCAL throwaway database only. The start of project-tracker-flow.mjs (Enginious OS upgrade, Phase 1: the Tracker). Runs seed/project-plan.sh first (Sales and Projects grants, the
# Inventory fixtures, two projects), then, through the REAL functions as the real people (mgr@ is the Project Manager, hr@ a member, ceo@ a founder), adds two FICTIONAL projects:
#   1. "Fictional Mall Kiosks": FOUR activations, ZERO requirements, and an EMPTY draft equipment request (the false "Nothing in the plan yet" case).
#   2. "Fictional Heritage Expo": EIGHT activations in three zones with a mix of states: a long bilingual title, stock-matched and unmatched hardware, released work (one in
#      review, one blocked with its reason), a client-supplied display, a bought one with no date, drafts, one activation with no requirements, and an accepted handover-style
#      scope. Nothing is submitted to the warehouse or reserved (that needs the Warehouse role); those states are covered by the unit tests.
# No production fixtures, no new migrations, no real project names. Usage: seed/project-tracker.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$HERE/project-plan.sh" >/dev/null
export PGPASSWORD=postgres; P="psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq"
CO=00000000-0000-4000-8000-00000000a001; U=00000000-0000-4000-8000
PM=$U-0000000000a4; HR=$U-0000000000a2; LEAD=$U-0000000000a7; CEO=$U-0000000000a3
as() { $P <<SQL | tail -1
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"$U-0000000000a$1","role":"authenticated"}', true);
$2;
commit;
SQL
}
item() { as 4 "select proj_dp_save_item('$1', null, '$2'::jsonb)" >/dev/null; }
iid() { $P -c "select id from proj_dp_items where project_id='$1' and item_key='$2'"; }
line() { as 4 "select proj_dp_save_line('$1', null, '$2'::jsonb)" >/dev/null; }
D=$(date -d '30 days' +%F)

# ---- 1. four activations, nothing broken down, an empty draft equipment request ----------------------------------------------------------------------------------
FOUR=$(as 3 "select proj_create_internal_project('$CO', 'Fictional Mall Kiosks (four activations, nothing broken down)', '$PM', false, 'normal', current_date, current_date + 45, 'Four kiosks for a fictional shopping mall.', 'Asia/Dubai')")
as 4 "select proj_add_member('$FOUR', '$HR', null)" >/dev/null
for t in "Welcome kiosk" "Wayfinding wall" "Photo corner" "Kids game table"; do item "$FOUR" "{\"title\":\"$t\",\"owner_id\":\"$PM\",\"needed_by\":\"$D\"}"; done
as 4 "select inv_create_request('project', '$FOUR', null, 'Delivery plan')" >/dev/null

# ---- 2. the exhibition: eight activations in three zones ---------------------------------------------------------------------------------------------------------
EXPO=$(as 3 "select proj_create_internal_project('$CO', 'Fictional Heritage Expo', '$PM', false, 'high', current_date, current_date + 60, 'A fictional heritage exhibition with eight interactive activations.', 'Asia/Dubai')")
as 4 "select proj_add_member('$EXPO', '$HR', null)" >/dev/null
as 4 "select proj_add_member('$EXPO', '$LEAD', null)" >/dev/null
SOON=$(date -d '12 days' +%F); LATE=$(date -d '40 days' +%F); PAST=$(date -d '-3 days' +%F)
item "$EXPO" "{\"zone\":\"Entrance\",\"title\":\"Smart Licensing\",\"owner_id\":\"$HR\",\"needed_by\":\"$SOON\",\"qty\":2}"
item "$EXPO" "{\"zone\":\"Entrance\",\"title\":\"Dubai Mobility Labs · مختبرات دبي للتنقل الذكي: an interactive demonstration of the autonomous shuttle, with a very long bilingual title\",\"owner_id\":\"$PM\",\"needed_by\":\"$LATE\"}"
item "$EXPO" "{\"zone\":\"Main hall\",\"title\":\"AI Platforms\",\"owner_id\":\"$PM\",\"needed_by\":\"$PAST\"}"
item "$EXPO" "{\"zone\":\"Main hall\",\"title\":\"Robot greeter\",\"owner_id\":\"$LEAD\",\"needed_by\":\"$LATE\"}"
item "$EXPO" "{\"zone\":\"Main hall\",\"title\":\"LED welcome wall\",\"owner_id\":\"$PM\",\"needed_by\":\"$SOON\",\"qty\":1}"
item "$EXPO" "{\"zone\":\"Lounge\",\"title\":\"Photo corner\",\"owner_id\":\"$HR\",\"needed_by\":\"$LATE\"}"
item "$EXPO" "{\"zone\":\"Lounge\",\"title\":\"Kids game table\",\"owner_id\":\"$PM\",\"needed_by\":\"$LATE\"}"
item "$EXPO" "{\"zone\":\"Lounge\",\"title\":\"VR gallery\",\"owner_id\":\"$LEAD\",\"needed_by\":\"$LATE\"}"
I1=$(iid "$EXPO" D001); I2=$(iid "$EXPO" D002); I3=$(iid "$EXPO" D003); I4=$(iid "$EXPO" D004); I5=$(iid "$EXPO" D005); I6=$(iid "$EXPO" D006); I8=$(iid "$EXPO" D008)
HOLO=$($P -c "select id from inv_items where name='Holofan 75 cm'"); LAP=$($P -c "select id from inv_items where name='Laptop 14 inch'"); HDMI=$($P -c "select id from inv_items where name='HDMI cable'")
# D001 Smart Licensing: two displays from stock, English ready / Arabic in review (a content line each), app testing
line "$I1" "{\"section\":\"hardware\",\"description\":\"Hologram display\",\"qty\":2,\"inv_item_id\":\"$HOLO\",\"notes\":\"75 cm hologram fan\",\"needed_by\":\"$SOON\"}"
line "$I1" "{\"section\":\"content\",\"description\":\"Eye test video (English)\",\"assignee_id\":\"$HR\",\"needed_by\":\"$SOON\",\"detail\":{\"deliverable_type\":\"Video\",\"count\":1,\"format\":\"MP4\"}}"
line "$I1" "{\"section\":\"content\",\"description\":\"Eye test video (Arabic)\",\"assignee_id\":\"$HR\",\"needed_by\":\"$SOON\",\"detail\":{\"deliverable_type\":\"Video\",\"count\":1,\"format\":\"MP4\"}}"
line "$I1" "{\"section\":\"apps\",\"description\":\"Licensing app test\",\"assignee_id\":\"$LEAD\",\"needed_by\":\"$SOON\"}"
# D002 Dubai Mobility Labs: a tablet not matched to stock (missing information), a scenario to write (draft)
line "$I2" "{\"section\":\"hardware\",\"description\":\"Tablet\",\"qty\":1,\"needed_by\":\"$LATE\"}"
line "$I2" "{\"section\":\"content\",\"description\":\"Scenario script\",\"assignee_id\":\"$PM\",\"needed_by\":\"$LATE\"}"
# D003 AI Platforms: a display from stock, a video that is blocked, a UI change; the ready-by date has passed
line "$I3" "{\"section\":\"hardware\",\"description\":\"Control laptop\",\"qty\":1,\"inv_item_id\":\"$LAP\",\"notes\":\"14 inch laptop\",\"needed_by\":\"$PAST\"}"
line "$I3" "{\"section\":\"content\",\"description\":\"Platform video\",\"assignee_id\":\"$PM\",\"needed_by\":\"$PAST\"}"
line "$I3" "{\"section\":\"apps\",\"description\":\"Dashboard UI changes\",\"assignee_id\":\"$LEAD\",\"needed_by\":\"$LATE\"}"
# D004 Robot greeter: bought with no expected date, an app to write
line "$I4" "{\"section\":\"hardware\",\"description\":\"Robot unit\",\"qty\":1,\"supply_route\":\"buy\",\"notes\":\"greeter robot\",\"assignee_id\":\"$LEAD\"}"
line "$I4" "{\"section\":\"apps\",\"description\":\"Greeting behaviour\",\"assignee_id\":\"$LEAD\",\"needed_by\":\"$LATE\"}"
# D005 LED welcome wall: stock-matched hardware, site work
line "$I5" "{\"section\":\"hardware\",\"description\":\"Signal cables\",\"qty\":12,\"inv_item_id\":\"$HDMI\",\"notes\":\"HDMI runs to the wall\",\"needed_by\":\"$SOON\"}"
line "$I5" "{\"section\":\"site\",\"description\":\"Mount the wall\",\"assignee_id\":\"$PM\",\"needed_by\":\"$SOON\"}"
# D006 Photo corner: content only
line "$I6" "{\"section\":\"content\",\"description\":\"Photo frame artwork\",\"assignee_id\":\"$HR\",\"needed_by\":\"$LATE\"}"
# D007 Kids game table: no requirements at all.
# D008 VR gallery: a client-supplied headset set, an app in progress
line "$I8" "{\"section\":\"hardware\",\"description\":\"VR headsets\",\"qty\":6,\"supply_route\":\"client\",\"notes\":\"client supplied\",\"detail\":{\"expected_date\":\"$LATE\"}}"
line "$I8" "{\"section\":\"apps\",\"description\":\"Gallery app\",\"assignee_id\":\"$LEAD\",\"needed_by\":\"$LATE\"}"
# Release D001, D003, D005 and D008: the work becomes tasks, the stock-matched hardware goes on the project's DRAFT equipment request (nothing is sent to Warehouse).
as 4 "select proj_dp_release('$EXPO', array['$I1','$I3','$I5','$I8']::uuid[])" >/dev/null
# States as the people doing the work would have left them (direct updates on the throwaway database): an Arabic video in review, a blocked video with its reason, an app in progress.
$P <<SQL
update proj_tasks set status='ready_for_review' where project_id='$EXPO' and title ilike '%Arabic%';
update proj_tasks set status='done', completed_at=now() where project_id='$EXPO' and title ilike '%(English)%';
update proj_tasks set blocked_at=now() - interval '2 days', blocked_reason='Waiting for the client script', unblock_owner_id='$PM', unblock_action='Chase the client for the script' where project_id='$EXPO' and title ilike '%Platform video%';
update proj_tasks set status='in_progress' where project_id='$EXPO' and title ilike '%Gallery app%';
SQL
echo "FOUR=$FOUR EXPO=$EXPO"
echo "project tracker seeded"
