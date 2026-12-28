select 'table|'||schemaname||'|'||tablename from pg_tables where schemaname='public'
union all select 'index|'||schemaname||'|'||indexname from pg_indexes where schemaname='public'
union all select 'function|'||n.nspname||'|'||p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')
union all select 'trigger|public|'||c.relname||'.'||t.tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname='public'
union all select 'type|'||n.nspname||'|'||t.typname from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typtype in ('e','d','r') 
union all select 'view|'||schemaname||'|'||viewname from pg_views where schemaname='public'
union all select 'sequence|'||schemaname||'|'||sequencename from pg_sequences where schemaname='public'
union all select 'policy|public|'||tablename||'.'||policyname from pg_policies where schemaname='public'
union all select 'storage_policy|storage|'||tablename||'.'||policyname from pg_policies where schemaname='storage'
union all select 'storage_bucket|storage|'||id from storage.buckets
order by 1;
