-- Multi-day events: one schedule for both sites, a reminder before every day, and a registration email.
--
--   event_days(event)          the event's days as [{ id, title, starts_at, ends_at }], oldest first. Read by
--                              mentorle.in as a computed column (select "days:event_days") and by the reminders.
--                                · events with a `sessions` list (Multiple Sessions in the event form): one day per
--                                  item, its IST date and times; id = the item's id (the key of its private link).
--                                · a single range over several IST dates with the end time after the start time
--                                  (12 Dec 10:00 → 14 Dec 17:00): one day per date, 10:00–17:00 each, id "day-<date>".
--                                · anything else: one day, start to end, id "main".
--                              Holds no links: those stay in event_meeting_links (20261024130000).
--   event_day_reminders        which days have had their "starts in 30 minutes" email, so each goes out once.
--   due_event_days()           days starting in 25–35 minutes without a reminder yet, with that day's link; for
--                              send-session-reminders (service role only).
--   request_session_reminder_emails()   also calls the function when an event day is coming up.
--   event_participants.confirmation_sent_at   the "you're registered" email (send-event-email) goes out once.
--
-- Rollback: supabase/rollbacks/20261210120000_multi_day_events.sql

CREATE OR REPLACE FUNCTION public.event_days(e public.events_programs)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  tz constant text := 'Asia/Kolkata';
  local_start timestamp;
  local_end timestamp;
  result jsonb;
BEGIN
  IF jsonb_typeof(e.sessions) = 'array' AND jsonb_array_length(e.sessions) > 0 THEN
    SELECT coalesce(jsonb_agg(d ORDER BY d->>'starts_at'), '[]'::jsonb) INTO result
    FROM (
      SELECT jsonb_build_object(
               'id', coalesce(nullif(s.item->>'id', ''), 'day-' || s.n),
               'title', nullif(btrim(coalesce(s.item->>'title', '')), ''),
               'starts_at', ((s.item->>'date') || ' ' || (s.item->>'start_time'))::timestamp AT TIME ZONE tz,
               'ends_at', ((s.item->>'date') || ' ' || (s.item->>'end_time'))::timestamp AT TIME ZONE tz
             ) AS d
      FROM jsonb_array_elements(e.sessions) WITH ORDINALITY AS s(item, n)
      WHERE jsonb_typeof(s.item) = 'object'
        AND coalesce(s.item->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
        AND coalesce(s.item->>'start_time', '') ~ '^\d{2}:\d{2}(:\d{2})?$'
        AND coalesce(s.item->>'end_time', '') ~ '^\d{2}:\d{2}(:\d{2})?$'
    ) days;
    IF result <> '[]'::jsonb THEN
      RETURN result;
    END IF;
  END IF;

  local_start := e.start_date AT TIME ZONE tz;
  local_end := coalesce(e.end_date, e.start_date) AT TIME ZONE tz;
  IF local_end::date > local_start::date
     AND local_end::time > local_start::time
     AND local_end::date - local_start::date < 31 THEN
    SELECT jsonb_agg(jsonb_build_object(
             'id', 'day-' || to_char(d, 'YYYY-MM-DD'),
             'title', NULL,
             'starts_at', (d::date + local_start::time) AT TIME ZONE tz,
             'ends_at', (d::date + local_end::time) AT TIME ZONE tz
           ) ORDER BY d)
      INTO result
    FROM generate_series(local_start::date, local_end::date, interval '1 day') AS d;
    RETURN result;
  END IF;

  RETURN jsonb_build_array(jsonb_build_object(
    'id', 'main', 'title', NULL, 'starts_at', e.start_date, 'ends_at', greatest(coalesce(e.end_date, e.start_date), e.start_date)
  ));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.event_days(public.events_programs) FROM public;
GRANT EXECUTE ON FUNCTION public.event_days(public.events_programs) TO anon, authenticated, service_role;

-- --- Reminder before each day -------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.event_day_reminders (
  event_id uuid NOT NULL REFERENCES public.events_programs(id) ON DELETE CASCADE,
  day_id text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, day_id)
);
ALTER TABLE public.event_day_reminders ENABLE ROW LEVEL SECURITY;
-- No policies: only the reminder function (service role) touches it.
REVOKE ALL ON public.event_day_reminders FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.due_event_days()
RETURNS TABLE (
  event_id uuid, slug text, event_title text, day_id text, day_title text, day_number integer, day_count integer,
  starts_at timestamptz, ends_at timestamptz, meeting_link text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id, e.slug, e.title, d.item->>'id', d.item->>'title', d.n::integer, jsonb_array_length(public.event_days(e)),
         (d.item->>'starts_at')::timestamptz, (d.item->>'ends_at')::timestamptz,
         coalesce(nullif(l.session_links->>(d.item->>'id'), ''), l.meeting_link)
  FROM public.events_programs e
  CROSS JOIN LATERAL jsonb_array_elements(public.event_days(e)) WITH ORDINALITY AS d(item, n)
  LEFT JOIN public.event_meeting_links l ON l.event_id = e.id
  WHERE coalesce(e.status, '') <> 'cancelled'
    AND e.start_date <= now() + interval '32 days'
    AND coalesce(e.end_date, e.start_date) >= now()
    AND (d.item->>'starts_at')::timestamptz BETWEEN now() + interval '25 minutes' AND now() + interval '35 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.event_day_reminders r WHERE r.event_id = e.id AND r.day_id = d.item->>'id')
    AND EXISTS (SELECT 1 FROM public.event_participants p WHERE p.event_id = e.id);
$$;
REVOKE EXECUTE ON FUNCTION public.due_event_days() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.due_event_days() TO service_role;

-- Same job as session reminders: call out only when a session or an event day is coming up.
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
  ) AND NOT EXISTS (SELECT 1 FROM public.due_event_days()) THEN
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

-- --- Registration email, once ---------------------------------------------------------------------------------

ALTER TABLE public.event_participants ADD COLUMN IF NOT EXISTS confirmation_sent_at timestamptz;
