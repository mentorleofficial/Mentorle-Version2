-- Rollback for 20261202120000_mentee_site_revalidate.sql: mentorle.in goes back to refreshing on its own cache
-- timer (a few minutes). The Vault secrets, if created, can stay or be deleted from the dashboard.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'mentorship_offerings', 'mentor_profiles', 'mentor_availability', 'mentor_availability_overrides', 'featured_mentors',
    'events_programs', 'resources', 'resource_formats', 'resource_categories', 'subscription_plans', 'users'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS notify_mentee_site ON public.%I', t);
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.notify_mentee_site();
