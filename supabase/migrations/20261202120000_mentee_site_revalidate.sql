-- Tell mentorle.in when its public data changes, so it refreshes at once instead of showing a cached copy for a few
-- minutes (a mentor's new session price could take minutes, or a hard refresh, to show; the booking dialog could
-- show the old price while checkout charged the new one).
--
-- After an insert / update / delete on a table the mentee site shows, a trigger POSTs {"table", "key"} to
-- <mentee_site_url>/api/revalidate with the shared secret. `key` says which page changed (the mentor's user id, the
-- event or book slug, the book of a format); mentorle.in clears that data's cache and reloads the affected pages so
-- the next visitor gets the new version (src/app/api/revalidate/route.ts). pg_net is asynchronous and only sends
-- after the transaction commits; a failure never blocks or fails the write.
--
-- Setup (once per database), in Supabase Vault:
--   select vault.create_secret('https://mentorle.in', 'mentee_site_url');
--   select vault.create_secret('<same value as REVALIDATE_SECRET on mentorle.in>', 'mentee_site_revalidate_secret');
-- Until both are set the triggers do nothing (local databases, previews).

-- TG_ARGV[0]: the column that identifies the page (omitted for tables that only affect listings).
CREATE OR REPLACE FUNCTION public.notify_mentee_site()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  base text;
  secret text;
  row_data jsonb;
  key text;
BEGIN
  SELECT decrypted_secret INTO base FROM vault.decrypted_secrets WHERE name = 'mentee_site_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'mentee_site_revalidate_secret';
  IF coalesce(base, '') = '' OR coalesce(secret, '') = '' THEN
    RETURN NULL;
  END IF;
  IF TG_NARGS > 0 THEN
    row_data := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
    key := row_data ->> TG_ARGV[0];
  END IF;
  PERFORM net.http_post(
    url := rtrim(base, '/') || '/api/revalidate',
    body := jsonb_build_object('table', TG_TABLE_NAME, 'key', key),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-revalidate-secret', secret),
    timeout_milliseconds := 5000
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A refresh is a nicety: never let it break the save.
  RAISE WARNING 'notify_mentee_site: %', SQLERRM;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.notify_mentee_site() FROM public, anon, authenticated;

DO $$
DECLARE
  item text[];
BEGIN
  -- {table, key column}; '' = no key.
  FOREACH item SLICE 1 IN ARRAY ARRAY[
    ARRAY['mentorship_offerings', 'mentor_id'],
    ARRAY['mentor_profiles', 'user_id'],
    ARRAY['mentor_availability', 'mentor_id'],
    ARRAY['mentor_availability_overrides', 'mentor_id'],
    ARRAY['featured_mentors', ''],
    ARRAY['events_programs', 'slug'],
    ARRAY['resources', 'slug'],
    ARRAY['resource_formats', 'resource_id'],
    ARRAY['resource_categories', ''],
    ARRAY['subscription_plans', '']
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS notify_mentee_site ON public.%I', item[1]);
    IF item[2] = '' THEN
      -- Listings only: one call per statement.
      EXECUTE format(
        'CREATE TRIGGER notify_mentee_site AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.notify_mentee_site()',
        item[1]
      );
    ELSE
      EXECUTE format(
        'CREATE TRIGGER notify_mentee_site AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.notify_mentee_site(%L)',
        item[1], item[2]
      );
    END IF;
  END LOOP;
END $$;

-- Users: only the fields the mentee site shows for mentors (name, photo, disabled), so sign-ins and other account
-- updates don't call out.
DROP TRIGGER IF EXISTS notify_mentee_site ON public.users;
CREATE TRIGGER notify_mentee_site
  AFTER UPDATE OF full_name, avatar_url, is_disabled ON public.users
  FOR EACH ROW
  WHEN (OLD.full_name IS DISTINCT FROM NEW.full_name OR OLD.avatar_url IS DISTINCT FROM NEW.avatar_url OR OLD.is_disabled IS DISTINCT FROM NEW.is_disabled)
  EXECUTE FUNCTION public.notify_mentee_site('id');
