-- READ-ONLY pre-flight checks for migrations 20260401 – 20260405.
-- Run in the Supabase SQL editor on the production project BEFORE applying them.
-- Nothing here modifies data. Each row is a check name and a count (0 is good).

select 'deals_without_owner' as check_name, count(*) as n
  from public.deals d
 where d.contact_id is null
    or not exists (select 1 from public.contacts c where c.id = d.contact_id and c.user_id is not null)

union all
select 'contacts_without_owner', count(*) from public.contacts where user_id is null

union all
select 'agent_memory_unresolvable_owner', count(*)
  from public.agent_memory m
 where m.contact_id is null
    or not exists (select 1 from public.contacts c where c.id = m.contact_id and c.user_id is not null)

union all
select 'calendar_events_unowned', count(*)
  from public.calendar_events e
 where e.contact_id is null
    or not exists (select 1 from public.contacts c where c.id = e.contact_id and c.user_id is not null)

union all
select 'calendar_events_end_before_start', count(*)
  from public.calendar_events
 where end_time is not null and start_time is not null and end_time < start_time

union all
select 'emails_queued_with_foreign_recipient', count(*)
  from public.emails e
  join public.contacts c on c.id = e.contact_id
 where e.status = 'queued' and lower(coalesce(e.to_email,'')) <> lower(coalesce(c.email,''))

union all
select 'inbound_email_duplicate_message_ids', count(*) from (
  select contact_id, message_id from public.emails
   where message_id is not null and coalesce(is_inbound,false) = true
   group by 1,2 having count(*) > 1) d

union all
select 'user_ai_settings_null_owner', count(*) from public.user_ai_settings where user_id is null

union all
select 'users_total', count(*) from auth.users;

-- Overlapping calendar events per user (the exclusion constraint in 20260402 is skipped if any exist):
select a.id as event_a, b.id as event_b, a.user_id
  from public.calendar_events a
  join public.calendar_events b
    on a.user_id = b.user_id and a.id < b.id
   and coalesce(a.status,'') <> 'cancelled' and coalesce(b.status,'') <> 'cancelled'
   and tstzrange(a.start_time, a.end_time) && tstzrange(b.start_time, b.end_time)
 limit 50;

-- Tenant-data policies that are still wide open (should be empty after the migrations,
-- except outbound_agents which becomes service-role only):
select schemaname, tablename, policyname, cmd, roles
  from pg_policies
 where schemaname = 'public'
   and (qual = 'true' or with_check = 'true')
 order by tablename, policyname;

-- Storage buckets that are public (generated-images / generated-thumbnails become private):
select id, public from storage.buckets where public;
