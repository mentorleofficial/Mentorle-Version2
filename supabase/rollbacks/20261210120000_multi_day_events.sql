-- Rollback for 20261210120000_multi_day_events.sql.
-- Restores the session-only reminder trigger function; event day reminders and the registration email stop.

CREATE OR REPLACE FUNCTION public.request_session_reminder_emails()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  base text;
  secret text;
BEGIN
  SELECT decrypted_secret INTO base FROM vault.decrypted_secrets WHERE name = 'project_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'cron_secret';
  IF coalesce(base, '') = '' OR coalesce(secret, '') = '' THEN
    RETURN NULL;
  END IF;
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
$$;
REVOKE EXECUTE ON FUNCTION public.request_session_reminder_emails() FROM public, anon, authenticated;

DROP FUNCTION IF EXISTS public.due_event_days();
DROP TABLE IF EXISTS public.event_day_reminders;
DROP FUNCTION IF EXISTS public.event_days(public.events_programs);
ALTER TABLE public.event_participants DROP COLUMN IF EXISTS confirmation_sent_at;
