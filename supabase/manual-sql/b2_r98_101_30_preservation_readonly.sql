-- Batch 2, rows 98 to 101: READ-ONLY preservation snapshot. Changes nothing. Run it BEFORE the migrations and AFTER them (and after a forward recovery) and compare the two results line by line.
-- Row counts and a fingerprint of the ordered ids and statuses. The migrations only replace functions and add columns/indexes, so every line must be identical; a difference is a stop.
select 'proj_handovers' as table_name, count(*) as row_count, md5(coalesce(string_agg(id::text || status::text, ',' order by id), '')) as fingerprint from proj_handovers
union all select 'proj_projects', count(*), md5(coalesce(string_agg(id::text || status::text, ',' order by id), '')) from proj_projects
union all select 'crm_approvals', count(*), md5(coalesce(string_agg(id::text || state::text, ',' order by id), '')) from crm_approvals
union all select 'inv_requests', count(*), md5(coalesce(string_agg(id::text || status::text, ',' order by id), '')) from inv_requests
union all select 'inv_request_lines', count(*), md5(coalesce(string_agg(id::text || status::text || qty::text, ',' order by id), '')) from inv_request_lines
union all select 'inv_reservations', count(*), md5(coalesce(string_agg(id::text || status::text || dispatched_qty::text || returned_qty::text, ',' order by id), '')) from inv_reservations
union all select 'inv_units', count(*), md5(coalesce(string_agg(id::text || lifecycle::text || custody_kind::text || coalesce(location_id::text, ''), ',' order by id), '')) from inv_units
union all select 'inv_balances', count(*), md5(coalesce(string_agg(id::text || qty::text, ',' order by id), '')) from inv_balances
union all select 'inv_transfers', count(*), md5(coalesce(string_agg(id::text || status::text, ',' order by id), '')) from inv_transfers
union all select 'inv_movements', count(*), md5(coalesce(string_agg(id::text, ',' order by id), '')) from inv_movements
union all select 'user_roles (grants and revocations)', count(*), md5(coalesce(string_agg(id::text || coalesce(revoked_at::text, '') || coalesce(company_id::text, '') || coalesce(country_code, ''), ',' order by id), '')) from user_roles
order by 1;
