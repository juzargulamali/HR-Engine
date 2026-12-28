-- Sales history (Batch 4 / R3 corrections O3 and O5). ADDITIVE and safe to run twice; edits no existing row and backfills nothing.
--
-- O3. A checklist row holds only its CURRENT file: "Needs revision" (or Missing, Not needed, a replacement, Remove) takes the previous file off the row and nothing said it had been there.
--     crm_file_request_history now keeps, from this migration on, which file was linked to a row, what it replaced or what was taken off, who did it and when. It is written by a trigger
--     on crm_file_requests, so every write path is covered and a repeated or refused save (which changes no file) adds nothing. No past association is invented.
--     READ: the people who can already read the checklist and the enquiry's files (crm_has_access). Nobody writes it through the API. File names are not copied: they are read from
--     crm_files under its own existing rules. A removed checklist row keeps its history.
--
-- O5. A pending approval request that is withdrawn because the quotation changed is now written once to the enquiry's timeline (who caused it, when, which request, why), in the same
--     transaction as the withdrawal. crm_quote_request_approval keeps its signature, owner, grants, checks and outcomes (body from 20270111000100 plus that one record).
--
-- CALLERS: the web build already deployed keeps working (no signature or response changes). The new web build reads crm_file_request_history, so apply this BEFORE deploying it.
-- ROLLBACK: supabase/manual-sql/saleshist_90_rollback.sql (stops the recording; keeps every recorded row).

create table if not exists crm_file_request_history (
  id               bigint generated always as identity primary key,
  request_id       uuid not null,                       -- no foreign key: the history outlives a removed checklist row
  opportunity_id   uuid not null references crm_opportunities(id) on delete cascade,
  company_id       uuid not null references companies(id),
  request_label    text not null,
  action           text not null check (action in ('linked', 'replaced', 'unlinked')),
  file_id          uuid,                                -- the file now on the row (null when taken off)
  previous_file_id uuid,                                -- the file that was on the row before
  state_after      text not null,                       -- the row's state after the change, or 'removed'
  actor_id         uuid references auth.users(id),      -- null = the system
  occurred_at      timestamptz not null default now()
);
create index if not exists idx_crm_file_request_history_opp on crm_file_request_history(opportunity_id, id);
alter table crm_file_request_history enable row level security;
drop policy if exists crm_file_request_history_select on crm_file_request_history;
create policy crm_file_request_history_select on crm_file_request_history for select using (crm_has_access(company_id));
revoke all on table crm_file_request_history from public, anon, authenticated;
grant select on table crm_file_request_history to authenticated;
-- The id column's counter. A hosted project's default privileges give every new sequence to anon and authenticated; only the recording trigger (and the owner) use this one, and an
-- identity insert needs no privilege on it. Running the file again restricts it again and leaves its position alone.
revoke all on sequence crm_file_request_history_id_seq from public, anon, authenticated;

create or replace function crm_file_request_history_record() returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare r crm_file_requests; v_old uuid; v_new uuid;
begin
  if tg_op = 'DELETE' then
    r := old; v_old := old.file_id;
    -- a row removed because its whole enquiry is being deleted leaves nothing to attach the history to
    if not exists (select 1 from crm_opportunities o where o.id = old.opportunity_id) then return null; end if;
  else
    r := new; v_new := new.file_id;
    if tg_op = 'UPDATE' then v_old := old.file_id; end if;
  end if;
  if v_old is not distinct from v_new then return null; end if;
  insert into crm_file_request_history (request_id, opportunity_id, company_id, request_label, action, file_id, previous_file_id, state_after, actor_id)
  values (r.id, r.opportunity_id, r.company_id, r.label, case when v_old is null then 'linked' when v_new is null then 'unlinked' else 'replaced' end,
          v_new, v_old, case when tg_op = 'DELETE' then 'removed' else r.state end, auth.uid());
  return null;
end;
$$;
revoke all on function crm_file_request_history_record() from public, anon, authenticated;
drop trigger if exists crm_file_requests_history on crm_file_requests;
create trigger crm_file_requests_history after insert or delete or update of file_id on crm_file_requests for each row execute function crm_file_request_history_record();

create or replace function crm_quote_request_approval(p_proposal uuid) returns uuid
language plpgsql security definer
set search_path = public
as $$
declare q crm_quotations; v_hash text; v_id uuid;
begin
  q := crm_quote_load_editable(p_proposal);
  -- An approval is bound to the exact version: a draft that still carries inherited terms is not a version that can go out (20270111000100).
  if crm_quote_terms_need_review(q.terms_label, q.terms) then
    raise exception 'Replace the terms carried over into this draft with the current estimate format before requesting approval (estimate page, Details step). Nothing was changed' using errcode = '23514';
  end if;
  v_hash := crm_quote_content_hash(p_proposal);
  -- The withdrawal and its timeline record are one statement: a row leaves 'pending' once, so it is recorded once; if the new request is then refused, both are undone together.
  with withdrawn as (
    update crm_approvals set state = 'changes_requested', decided_by = auth.uid(), decided_at = now(),
           instruction = 'Withdrawn automatically: the quotation changed after approval was requested'
     where proposal_id = p_proposal and state = 'pending' and quote_content_hash is distinct from v_hash
    returning requested_by, requested_at
  )
  insert into crm_opportunity_events (opportunity_id, company_id, kind, from_value, to_value, reason, actor_id)
  select q.opportunity_id, q.company_id, 'approval', 'pending', 'superseded',
         format('Request for %s revision %s, asked for by %s on %s (Dubai), withdrawn automatically because the quotation changed after approval was requested',
                q.reference, q.revision, coalesce(crm_person_name(w.requested_by), 'a colleague'), to_char(w.requested_at at time zone 'Asia/Dubai', 'DD Mon YYYY HH24:MI')),
         auth.uid()
    from withdrawn w;
  v_id := crm_request_approval(q.opportunity_id, p_proposal);
  update crm_approvals set quote_content_hash = v_hash where id = v_id;
  return v_id;
end;
$$;
