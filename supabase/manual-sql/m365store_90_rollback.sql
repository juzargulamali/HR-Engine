-- RECOVERY / REVERSAL of 20270126001400 ONLY. Never run hosted by Claude. Read the whole file first.
-- It REFUSES to run when any Microsoft-only file reference exists (those references are the only link between an OS record and its file in Microsoft: dropping them would orphan the files
-- and silently resume Supabase Storage as the place to look). In that case the recovery is FORWARD: re-apply the migration (idempotent) and, if the mode must stop, use
-- file_storage_set_microsoft_only(false, '<reason>', true) deliberately; see the owner runbook, "Recovery".
-- With NO references and the mode OFF it removes the write-ban trigger, the two policies, the functions and the four tables, in one transaction, and touches no file, bucket or other policy.
begin;
do $$ begin
  if to_regclass('public.file_private_refs') is not null and exists (select 1 from file_private_refs) then
    raise exception 'Microsoft-only file references exist. Do not roll back: recover forward (see the runbook). Nothing was changed.';
  end if;
  if to_regclass('public.file_storage_mode') is not null and (select microsoft_only from file_storage_mode where singleton) then
    raise exception 'The Microsoft-only mode is ON. Turn it off deliberately first. Nothing was changed.';
  end if;
end $$;
drop trigger if exists file_storage_write_ban on storage.objects;
drop policy if exists file_storage_microsoft_only_insert on storage.objects;
drop policy if exists file_storage_microsoft_only_update on storage.objects;
-- the two quotation/logo functions go back to their ORIGINAL definitions (20261220000100); the four commercial functions are dropped
create or replace function crm_set_company_logo(p_company uuid, p_path text) returns void
language plpgsql security definer
set search_path = public
as $$
begin
  perform crm_require_user();
  if not has_role('sys_admin') then raise exception 'Only a System Administrator can change company details' using errcode = '42501'; end if;
  if p_path is not null then
    if p_path !~ ('^' || p_company::text || '/[0-9a-f-]{36}-logo\.(png|jpg|webp)$') then
      raise exception 'Invalid logo path' using errcode = '22023';
    end if;
    if not exists (select 1 from storage.objects where bucket_id = 'company-logos' and name = p_path) then
      raise exception 'The logo file was not found' using errcode = 'P0002';
    end if;
  end if;
  update companies set logo_path = p_path where id = p_company;
  if not found then raise exception 'Company not found' using errcode = 'P0002'; end if;
end;
$$;
create or replace function crm_quote_check_asset(p_proposal uuid, a jsonb, p_name text, p_what text) returns void
language plpgsql stable security definer
set search_path = public
as $$
begin
  if a is null or jsonb_typeof(a) <> 'object' then raise exception '% must be pinned to this quotation before it can be issued', p_what using errcode = '23514'; end if;
  if coalesce(a->>'sha256', '') !~ '^[0-9a-f]{64}$' or coalesce(a->>'mime_type', '') not in ('image/png', 'image/jpeg', 'image/webp')
     or coalesce(a->>'path', '') !~ ('^' || p_proposal::text || '/' || p_name || '-' || coalesce(a->>'sha256', '') || '\.(png|jpg|webp)$') then
    raise exception '% was not pinned correctly', p_what using errcode = '22023';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'quotation-assets' and name = a->>'path') then
    raise exception '% was not found in the quotation store', p_what using errcode = 'P0002';
  end if;
end;
$$;
drop function if exists crm_register_microsoft_file(uuid, uuid, text, text, bigint, text, text, text);
drop function if exists crm_ms_upload_check(uuid, text);
drop function if exists proj_register_microsoft_file(uuid, uuid, text, text, bigint, text, text, text, boolean);
drop function if exists proj_ms_upload_check(uuid, text, boolean);
drop function if exists file_storage_write_ban();
drop function if exists file_private_ref_remove(uuid, uuid);
drop function if exists file_private_ref_by_source(text);
drop function if exists file_private_ref_current(text, uuid, text);
drop function if exists file_private_ref_register(uuid, uuid, text, uuid, text, text, text, text, text, text, text, text, bigint, text, text, text, text, text, boolean, text);
drop function if exists file_private_library_ok(uuid, text, text, text, text, text);
drop function if exists file_private_library_get(uuid, text);
drop table if exists file_private_refs;
drop function if exists file_private_refs_guard();
drop table if exists file_private_libraries;
drop function if exists file_storage_set_microsoft_only(boolean, text, boolean);
drop function if exists file_storage_microsoft_only();
drop function if exists file_storage_legacy_reads_allowed();
drop function if exists file_storage_set_legacy_reads(boolean, text);
drop table if exists file_storage_mode_log;
drop table if exists file_storage_mode;
commit;
