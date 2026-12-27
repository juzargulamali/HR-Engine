-- READ-ONLY preservation check for row 102. Run the same file BEFORE and AFTER the migration (and after any rehearsal); every value must be identical. Changes nothing.
-- Nothing here may change because of this migration: object counts per bucket, bucket settings, and the permissive storage policies.
select 'storage.objects total' as what, count(*)::text as value from storage.objects
union all select 'objects per bucket: ' || bucket_id, count(*)::text from storage.objects group by bucket_id
union all select 'bucket ' || id || ' public=' || public::text || ' limit=' || coalesce(file_size_limit::text, 'none'), '1' from storage.buckets
union all select 'permissive policy ' || policyname, md5(coalesce(qual, '') || coalesce(with_check, '')) from pg_policies where schemaname='storage' and tablename='objects' and permissive='PERMISSIVE'
union all select 'file_workspaces rows', count(*)::text from file_workspaces
union all select 'file_item_refs rows', count(*)::text from file_item_refs
order by 1;
