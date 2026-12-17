#!/usr/bin/env bash
# LOCAL throwaway database only. Seed for project-tracker-2a2b-flow.mjs (Tracker 2A + 2B). Runs seed/project-tracker.sh first (the six-row baseline project and the people), then adds ONE
# FICTIONAL activation project through the REAL functions as the real people:
#   "Fictional Screens Activation": accepted handover technologies (LED wall, Media player, Kiosk, Speaker), two screens, three bilingual videos (separate English and Arabic requirements),
#   and one fabrication photo requirement. Nothing is grouped, tagged or requested yet: the browser flow does that through the screens.
# Also a COMPLETED project and a second project the restricted member is not on. No production data, no migrations.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PGPASSWORD=postgres; P="psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq"
# The base seed rebuilds people and grants: run it only on a fresh local stack (reset.sh first). Re-running this script on the same database just adds one more activation project.
if [ "$($P -c "select count(*) from proj_projects where name = 'Fictional Heritage Expo'")" = "0" ]; then "$HERE/project-tracker.sh" >/dev/null; fi
CO=00000000-0000-4000-8000-00000000a001; U=00000000-0000-4000-8000
PM=$U-0000000000a4; HR=$U-0000000000a2; LEAD=$U-0000000000a7; CEO=$U-0000000000a3
as() { $P <<SQL | tail -1
begin; set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"$U-0000000000a$1","role":"authenticated"}', true);
$2;
commit;
SQL
}
ACT=$(as 3 "select proj_create_internal_project('$CO', 'Fictional Screens Activation', '$PM', false, 'high', current_date, current_date + 60, 'Two fictional screens with bilingual videos.', 'Asia/Dubai')")
as 4 "select proj_add_member('$ACT', '$HR', null)" >/dev/null
as 4 "select proj_add_member('$ACT', '$LEAD', null)" >/dev/null
$P -c "insert into proj_project_details (project_id, location, site_timezone, technologies) values ('$ACT', 'Fictional Hall', 'Asia/Dubai', '[{\"name\":\"LED wall\",\"qty\":2},{\"name\":\"Media player\",\"qty\":2},{\"name\":\"Kiosk\",\"qty\":1},{\"name\":\"Speaker\",\"qty\":1}]'::jsonb) on conflict (project_id) do update set technologies = excluded.technologies, site_timezone = excluded.site_timezone"
as 4 "select proj_dp_delegate('$ACT', 'content', '$HR')" >/dev/null
# A completed project (reads still work, edits refused)
DONE=$(as 3 "select proj_create_internal_project('$CO', 'Fictional Completed Fit-out', '$PM', false, 'normal', current_date - 30, current_date - 1, 'A finished fictional job.', 'Asia/Dubai')")
as 4 "select proj_add_member('$DONE', '$HR', null)" >/dev/null
echo "$ACT" > /tmp/tracker-2a2b-project.id
echo "ACT=$ACT DONE=$DONE"
