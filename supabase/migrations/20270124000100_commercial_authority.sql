-- Commercial privacy, step 1 of 2 (ADDITIVE ONLY): who may read the commercial detail of an enquiry.
--
-- RULE (owner decision, 2026-12-19): the commercial detail of one enquiry (value, payment terms, purchase order, quotes, estimates, priced files,
-- closure and payment records, and the audit images of those) may be read by exactly three kinds of person and nobody else:
--   1. the two commercial authorities the owner designates (today Juzar Gulamali and Rafi Ullah), and
--   2. the CURRENT owner of that enquiry, if their account is active and they hold a valid Sales grant for the enquiry's company.
-- No manager, Project Manager, Finance, administrator, uploader, previous owner or "all Sales" exception exists.
--
-- WHY A NEW TABLE. A "founder" in Sales is only a capability on a grant row, and any founder can grant founder to any active user (crm_grant_access,
-- 20261215000000), so the founder grant alone cannot be the two-person rule. This table is the explicit two-identity list. It is provisioned ONLY by the
-- owner's manual SQL (supabase/manual-sql/crm_commercial_authority_provision.sql); no screen, function or client can write it, and it holds no name or
-- e-mail (a person is a user id). A designation counts only while the same person STILL holds an active founder grant and an active profile, so removing
-- the founder grant removes the authority, and adding more founders adds none.
--
-- This file changes no policy and no existing function: installing it alone changes nothing a person can see. Step 2 (20270124000200) switches the policies
-- and refuses to run for a company with Sales grants and no designated authority, so the switch can never lock everyone out or leave a gap.
--
-- ROLLBACK: drop the four functions then the table (only after step 2 has been rolled back).

create table if not exists crm_commercial_authorities (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references companies(id),
  user_id       uuid not null references auth.users(id) on delete cascade,
  designated_by uuid references auth.users(id),
  designated_at timestamptz not null default now(),
  revoked_at    timestamptz,
  revoked_by    uuid references auth.users(id),
  note          text
);
create unique index if not exists uq_crm_commercial_authorities_active
  on crm_commercial_authorities(user_id, company_id) where revoked_at is null;

alter table crm_commercial_authorities enable row level security;
-- No policy at all and no privilege: not even a signed-in founder can read or write this table. Only the functions below look at it.
revoke all on table crm_commercial_authorities from public, anon, authenticated;

-- Is the caller a designated commercial authority for this company? Designation AND an active founder grant AND an active profile.
create or replace function crm_is_commercial_authority(p_company_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select p_company_id is not null and exists (
    select 1
    from crm_commercial_authorities a
    join crm_company_grants g on g.user_id = a.user_id and g.company_id = a.company_id and g.revoked_at is null and 'founder' = any (g.capabilities)
    join profiles p on p.id = a.user_id and p.is_active
    where a.user_id = auth.uid() and a.company_id = p_company_id and a.revoked_at is null
  );
$$;

-- The one row-level test: caller has a valid Sales grant for the company AND (is a commercial authority OR is the current owner).
create or replace function crm_can_view_commercial_row(p_company_id uuid, p_owner_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select crm_has_access(p_company_id) and (crm_is_commercial_authority(p_company_id) or (p_owner_id is not null and p_owner_id = auth.uid()));
$$;

create or replace function crm_can_view_commercial(p_opportunity_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select crm_can_view_commercial_row(o.company_id, o.owner_id) from crm_opportunities o where o.id = p_opportunity_id), false);
$$;

create or replace function crm_can_view_commercial_proposal(p_proposal_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select crm_can_view_commercial_row(o.company_id, o.owner_id)
                   from crm_proposals pr join crm_opportunities o on o.id = pr.opportunity_id where pr.id = p_proposal_id), false);
$$;

revoke all on function crm_is_commercial_authority(uuid), crm_can_view_commercial_row(uuid, uuid), crm_can_view_commercial(uuid), crm_can_view_commercial_proposal(uuid) from public, anon;
grant execute on function crm_is_commercial_authority(uuid), crm_can_view_commercial_row(uuid, uuid), crm_can_view_commercial(uuid), crm_can_view_commercial_proposal(uuid) to authenticated;
