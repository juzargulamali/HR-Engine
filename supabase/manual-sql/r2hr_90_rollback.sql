-- EMERGENCY REVERSAL of 20270122000200_hr_suggestions_scope. Re-opens EVERY company's AI suggestions (HR suggestions) to any HR Admin and removes the
-- pending-only update guard. Exact state afterwards = before the migration: only the original ai_drafts_select / ai_drafts_update policies remain. No data is changed.
-- Default recovery is to re-apply the migration. Never run hosted by Claude. One transaction, safe to run twice. Does not touch pay_session_active().
begin;
drop trigger if exists ai_drafts_guard_update on public.ai_drafts;
drop function if exists public.ai_drafts_guard_update();
drop policy if exists ai_drafts_hr_scope_select on public.ai_drafts;
drop policy if exists ai_drafts_hr_scope_update on public.ai_drafts;
drop function if exists public.ai_draft_hr_in_scope(text, uuid, jsonb);
commit;
