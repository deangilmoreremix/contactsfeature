/*
  # Remove leftover "any signed-in user" policies

  Older migrations (20260121191904 consolidate, 20260302011907 tighten) left `FOR ALL TO authenticated USING (true)` policies behind:
  the tightening step dropped policy names with underscores while the consolidated ones were named with spaces, and the calendar migration
  added owner policies without dropping the permissive one. Permissive policies are OR-ed, so any signed-in user could read and write every
  user's agent_threads, autopilot_state and calendar_events rows, and edit global tooltips / playbooks / outbound agents.

  ## Changes
  - agent_threads, autopilot_state, calendar_events: drop the permissive policy (owner-scoped policies already exist for each).
  - outbound_agents, playbooks, tooltip_categories, tooltip_configurations: global reference data. Signed-in users keep read access, writes are service_role only.
*/

DROP POLICY IF EXISTS "Authenticated users can access agent threads" ON agent_threads;
DROP POLICY IF EXISTS "Authenticated users can access autopilot state" ON autopilot_state;
DROP POLICY IF EXISTS "Authenticated users can access calendar events" ON calendar_events;

DROP POLICY IF EXISTS "Authenticated users can access outbound agents" ON outbound_agents;
DROP POLICY IF EXISTS "outbound_agents_select_authenticated" ON outbound_agents;
CREATE POLICY "outbound_agents_select_authenticated" ON outbound_agents FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated users can access playbooks" ON playbooks;
DROP POLICY IF EXISTS "Authenticated users can read playbooks" ON playbooks;
CREATE POLICY "Authenticated users can read playbooks" ON playbooks FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated users can access tooltip categories" ON tooltip_categories;
DROP POLICY IF EXISTS "Authenticated users can read tooltip categories" ON tooltip_categories;
CREATE POLICY "Authenticated users can read tooltip categories" ON tooltip_categories FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated users can access tooltip configs" ON tooltip_configurations;
DROP POLICY IF EXISTS "Authenticated users can read tooltip configs" ON tooltip_configurations;
CREATE POLICY "Authenticated users can read tooltip configs" ON tooltip_configurations FOR SELECT TO authenticated USING (true);
