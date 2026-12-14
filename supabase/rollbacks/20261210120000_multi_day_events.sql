-- Rollback for 20261210120000_multi_day_events.sql.
-- Puts back the session-only reminder trigger function (at the end); event day reminders and the registration email stop.

DROP FUNCTION IF EXISTS public.due_event_days();
DROP TABLE IF EXISTS public.event_day_reminders;
DROP FUNCTION IF EXISTS public.event_days(public.events_programs);
ALTER TABLE public.event_participants DROP COLUMN IF EXISTS confirmation_sent_at;

-- Functions this migration changed, put back exactly as they were before it ran (definitions and permissions
-- taken from the database just before the migration). Last, so the columns and tables above are already gone.

CREATE OR REPLACE FUNCTION public.request_session_reminder_emails()
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  base text;
  secret text;
BEGIN
  SELECT decrypted_secret INTO base FROM vault.decrypted_secrets WHERE name = 'project_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'cron_secret';
  IF coalesce(base, '') = '' OR coalesce(secret, '') = '' THEN
    RETURN NULL;
  END IF;
  -- Only call out when a session is actually coming up (saves edge-function invocations).
  IF NOT EXISTS (
    SELECT 1 FROM public.sessions
     WHERE status = 'booked' AND reminder_sent_at IS NULL
       AND scheduled_at BETWEEN now() + interval '25 minutes' AND now() + interval '35 minutes'
  ) THEN
    RETURN NULL;
  END IF;
  RETURN net.http_post(
    url := rtrim(base, '/') || '/functions/v1/send-session-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret),
    body := '{}'::jsonb
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.request_session_reminder_emails() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_session_reminder_emails() TO service_role;
