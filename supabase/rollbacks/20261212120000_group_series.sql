-- Rollback for 20261212120000_group_series. Run the rollback for anything newer first.
-- Group members' sessions stay as ordinary sessions (schedule_id is dropped); group payments already taken are kept.
-- The functions it changed are put back as they were at the end.

-- One booked session per mentor and start time comes back, so a group date with more than one booked member stops
-- the rollback here, before anything changes. Cancel those members' sessions (or all but one) first.
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.sessions WHERE status = 'booked' GROUP BY mentor_id, scheduled_at HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE EXCEPTION '% group date(s) still have more than one booked member. Cancel those sessions first, then run this rollback again.', n;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.remove_group_member(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.cancel_group_rest(uuid, text);
DROP FUNCTION IF EXISTS public.cancel_group_date(uuid, text);
DROP FUNCTION IF EXISTS public.move_group_date(uuid, timestamptz);
DROP FUNCTION IF EXISTS public.complete_paid_group(uuid);
DROP FUNCTION IF EXISTS public.prepare_paid_group(uuid, uuid);
DROP FUNCTION IF EXISTS public.join_group(uuid, text);
DROP FUNCTION IF EXISTS public.add_group_member(uuid, uuid, uuid[], text);
DROP FUNCTION IF EXISTS public.check_group_join(uuid, uuid);
DROP FUNCTION IF EXISTS public.group_schedule(uuid);
DROP FUNCTION IF EXISTS public.set_group_schedule(uuid, timestamptz[]);
DROP FUNCTION IF EXISTS public.preview_group_schedule(uuid, timestamptz[]);
DROP FUNCTION IF EXISTS public.my_group_offering(uuid);
DROP FUNCTION IF EXISTS public.mentor_busy_reason(uuid, timestamptz, integer, uuid);

DROP TRIGGER IF EXISTS guard_schedule_mode_change ON public.mentorship_offerings;
DROP FUNCTION IF EXISTS public.guard_schedule_mode_change();

DROP INDEX IF EXISTS public.sessions_group_member_unique;
DROP INDEX IF EXISTS public.sessions_mentor_slot_unique;
DROP INDEX IF EXISTS public.sessions_schedule_idx;
ALTER TABLE public.sessions DROP COLUMN IF EXISTS schedule_id;
CREATE UNIQUE INDEX sessions_mentor_slot_unique ON public.sessions (mentor_id, scheduled_at) WHERE status = 'booked';

DROP TABLE IF EXISTS public.offering_schedule;

-- Group payments already taken are real money records, so they stay as they are: the check then covers new rows only.
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.payments WHERE kind <> ALL (ARRAY['session', 'event', 'addon', 'subscription', 'membership', 'order', 'course'])) THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_kind_check
      CHECK (kind = ANY (ARRAY['session', 'event', 'addon', 'subscription', 'membership', 'order', 'course'])) NOT VALID;
  ELSE
    ALTER TABLE public.payments ADD CONSTRAINT payments_kind_check
      CHECK (kind = ANY (ARRAY['session', 'event', 'addon', 'subscription', 'membership', 'order', 'course']));
  END IF;
END $$;

ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_schedule_mode_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS schedule_mode;

-- Functions this migration changed, put back exactly as they were before it ran (definitions and permissions
-- taken from the database just before the migration). Last, so the columns and tables above are already gone.

CREATE OR REPLACE FUNCTION public.check_course_slots(_offering_id uuid, _slots timestamp with time zone[])
 RETURNS timestamp with time zone[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  o record;

  sorted timestamptz[];

  i integer;

BEGIN

  SELECT off.id, off.session_count, off.duration_minutes, coalesce(mp.buffer_time_minutes, 0) AS buffer

    INTO o

  FROM public.mentorship_offerings off

  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id

  WHERE off.id = _offering_id;

  IF o.id IS NULL THEN

    RAISE EXCEPTION 'This course isn''t available to book' USING ERRCODE = 'P0001';

  END IF;

  SELECT array_agg(DISTINCT s ORDER BY s) INTO sorted FROM unnest(_slots) s WHERE s IS NOT NULL;

  IF coalesce(array_length(sorted, 1), 0) <> o.session_count OR array_length(_slots, 1) <> o.session_count THEN

    RAISE EXCEPTION 'Pick % different times, one for each session', o.session_count USING ERRCODE = 'P0001';

  END IF;

  IF sorted[o.session_count] > now() + interval '90 days' THEN

    RAISE EXCEPTION 'Every session must be within the next 90 days' USING ERRCODE = 'P0001';

  END IF;

  FOR i IN 1 .. o.session_count LOOP

    IF i > 1 AND sorted[i] < sorted[i - 1] + make_interval(mins => o.duration_minutes + o.buffer) THEN

      RAISE EXCEPTION 'Two of the times you picked overlap. Pick another time for one of them.' USING ERRCODE = 'P0001';

    END IF;

    IF NOT EXISTS (

      SELECT 1 FROM public.mentor_open_slots(o.id, (sorted[i] AT TIME ZONE 'Asia/Kolkata')::date, 1, NULL) s WHERE s.starts_at = sorted[i]

    ) THEN

      RAISE EXCEPTION 'The time for one of the sessions (%) is no longer available. Please pick another.',

        to_char(sorted[i] AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') USING ERRCODE = '23P01';

    END IF;

  END LOOP;

  RETURN sorted;

END;

$function$;
REVOKE ALL ON FUNCTION public.check_course_slots(uuid,timestamp with time zone[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_course_slots(uuid,timestamp with time zone[]) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_course_booking()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

BEGIN

  IF NEW.offering_id IS NULL OR NEW.series_id IS NOT NULL THEN

    RETURN NEW;

  END IF;

  IF EXISTS (SELECT 1 FROM public.mentorship_offerings o WHERE o.id = NEW.offering_id AND o.session_count > 1) THEN

    RAISE EXCEPTION 'This is a course: book all of its sessions together' USING ERRCODE = 'P0001';

  END IF;

  RETURN NEW;

END;

$function$;
REVOKE ALL ON FUNCTION public.guard_course_booking() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guard_course_booking() TO service_role;

CREATE OR REPLACE FUNCTION public.mentor_open_slots(_offering_id uuid, _from date DEFAULT NULL::date, _days integer DEFAULT 90, _ignore_session_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(starts_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  tz constant text := 'Asia/Kolkata';
  o record;
  today date := (now() AT TIME ZONE tz)::date;
  first_day date;
  last_day date;
BEGIN
  SELECT off.id, off.mentor_id, off.duration_minutes, mp.minimum_notice_hours, mp.buffer_time_minutes
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  JOIN public.users u ON u.id = off.mentor_id
  WHERE off.id = _offering_id AND off.status = 'active' AND mp.is_active AND NOT u.is_disabled;
  IF o.id IS NULL OR coalesce(o.duration_minutes, 0) <= 0 THEN
    RETURN;
  END IF;

  first_day := greatest(coalesce(_from, today), today);
  last_day := least(first_day + greatest(coalesce(_days, 90), 1) - 1, today + 90);
  IF last_day < first_day THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH days AS (
    SELECT d::date AS day FROM generate_series(first_day, last_day, interval '1 day') d
  ),
  ranges AS (
    -- a date with overrides uses only those (any "unavailable" override blocks the whole day)
    SELECT dy.day, ov.start_time, ov.end_time
    FROM days dy
    JOIN public.mentor_availability_overrides ov ON ov.mentor_id = o.mentor_id AND ov.date = dy.day
    WHERE NOT ov.is_unavailable AND ov.start_time IS NOT NULL AND ov.end_time IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.mentor_availability_overrides x
                      WHERE x.mentor_id = o.mentor_id AND x.date = dy.day AND x.is_unavailable)
    UNION ALL
    SELECT dy.day, a.start_time, a.end_time
    FROM days dy
    JOIN public.mentor_availability a ON a.mentor_id = o.mentor_id AND a.day_of_week = extract(dow FROM dy.day)::int
    WHERE NOT EXISTS (SELECT 1 FROM public.mentor_availability_overrides x WHERE x.mentor_id = o.mentor_id AND x.date = dy.day)
  ),
  candidates AS (
    SELECT DISTINCT ((r.day + r.start_time + make_interval(mins => n * o.duration_minutes)) AT TIME ZONE tz) AS slot_start
    FROM ranges r,
      generate_series(0, ((extract(epoch FROM (r.end_time - r.start_time)) / 60)::int - o.duration_minutes) / o.duration_minutes) n
    WHERE r.end_time > r.start_time
      AND (extract(epoch FROM (r.end_time - r.start_time)) / 60)::int >= o.duration_minutes
  ),
  busy AS (
    SELECT s.scheduled_at AS b_start, s.scheduled_at + make_interval(mins => s.duration_minutes) AS b_end
    FROM public.sessions s
    WHERE s.mentor_id = o.mentor_id AND s.status = 'booked' AND s.id IS DISTINCT FROM _ignore_session_id
    UNION ALL
    SELECT ep.start_date, ep.end_date
    FROM public.events_programs ep
    WHERE ep.created_by = o.mentor_id AND ep.status IN ('upcoming', 'ongoing')
      AND (ep.sessions IS NULL OR jsonb_typeof(ep.sessions) <> 'array' OR jsonb_array_length(ep.sessions) = 0)
    UNION ALL
    SELECT ((e->>'date') || ' ' || (e->>'start_time') || ':00 ' || tz)::timestamptz,
           ((e->>'date') || ' ' || (e->>'end_time') || ':00 ' || tz)::timestamptz
    FROM public.events_programs ep, LATERAL jsonb_array_elements(ep.sessions) e
    WHERE ep.created_by = o.mentor_id AND ep.status IN ('upcoming', 'ongoing')
      AND jsonb_typeof(ep.sessions) = 'array' AND jsonb_array_length(ep.sessions) > 0
    UNION ALL
    SELECT h.scheduled_at, h.scheduled_at + make_interval(mins => h.duration_minutes)
    FROM public.slot_holds h
    WHERE h.mentor_id = o.mentor_id AND h.expires_at > now()
  )
  SELECT c.slot_start
  FROM candidates c
  WHERE c.slot_start >= now() + greatest(make_interval(hours => o.minimum_notice_hours), interval '5 minutes')
    AND NOT EXISTS (
      SELECT 1 FROM busy b
      WHERE c.slot_start < b.b_end + make_interval(mins => o.buffer_time_minutes)
        AND b.b_start < c.slot_start + make_interval(mins => o.duration_minutes + o.buffer_time_minutes)
    )
  ORDER BY c.slot_start;
END;
$function$;
REVOKE ALL ON FUNCTION public.mentor_open_slots(uuid,date,integer,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_open_slots(uuid,date,integer,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mentor_open_slots(uuid,date,integer,uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.mentor_open_slots(uuid,date,integer,uuid) TO service_role;

DROP FUNCTION IF EXISTS public.my_offering_invites();
CREATE OR REPLACE FUNCTION public.my_offering_invites()
 RETURNS TABLE(invite_id uuid, status text, invited_at timestamp with time zone, offering_id uuid, title text, description text, duration_minutes integer, price numeric, is_free boolean, plus_eligible boolean, mentor_id uuid, mentor_name text, mentor_avatar_url text, mentor_slug text, mentor_role text, session_count integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

  SELECT i.id, i.status, i.invited_at,

         o.id, o.title, o.description, o.duration_minutes, o.price, coalesce(o.is_free, false), coalesce(o.plus_eligible, false),

         o.mentor_id, u.full_name, u.avatar_url, mp.slug, mp."current_role", o.session_count

  FROM public.offering_invites i

  JOIN public.mentorship_offerings o ON o.id = i.offering_id

  JOIN public.users u ON u.id = o.mentor_id

  JOIN public.mentor_profiles mp ON mp.user_id = o.mentor_id

  WHERE i.mentee_id = auth.uid()

    AND i.status <> 'revoked'

    AND o.status = 'active'

    AND o.visibility = 'invite_only'

    AND mp.is_active AND NOT coalesce(u.is_disabled, false)

  ORDER BY (i.status = 'booked'), i.invited_at DESC;

$function$;
REVOKE ALL ON FUNCTION public.my_offering_invites() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_offering_invites() TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_offering_invites() TO service_role;

CREATE OR REPLACE FUNCTION public.prepare_paid_session(_user_id uuid, _offering_id uuid, _scheduled_at timestamp with time zone)
 RETURNS TABLE(mentor_id uuid, title text, duration_minutes integer, price numeric, mentor_payout numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  o record;

  payout numeric;

BEGIN

  IF NOT public.has_role(_user_id, 'mentee'::public.app_role) THEN

    RAISE EXCEPTION 'Only mentee accounts can book sessions' USING ERRCODE = '42501';

  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.mentee_profiles WHERE user_id = _user_id AND onboarded_at IS NOT NULL) THEN

    RAISE EXCEPTION 'Finish your profile before booking' USING ERRCODE = 'P0001';

  END IF;

  SELECT off.id, off.mentor_id, off.title, off.price, off.duration_minutes, off.is_free, off.visibility, off.session_count

    INTO o

  FROM public.mentorship_offerings off

  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id

  JOIN public.users u ON u.id = off.mentor_id

  WHERE off.id = _offering_id AND off.status = 'active' AND mp.is_active AND NOT u.is_disabled;

  IF o.id IS NULL THEN

    RAISE EXCEPTION 'This session isn''t available to book' USING ERRCODE = 'P0001';

  END IF;

  IF o.session_count > 1 THEN

    RAISE EXCEPTION 'This is a course: book all of its sessions together' USING ERRCODE = 'P0001';

  END IF;

  IF o.visibility = 'invite_only' AND NOT EXISTS (

    SELECT 1 FROM public.offering_invites i WHERE i.offering_id = o.id AND i.mentee_id = _user_id AND i.status <> 'revoked'

  ) THEN

    RAISE EXCEPTION 'This session is by invitation only' USING ERRCODE = '42501';

  END IF;

  IF o.mentor_id = _user_id THEN

    RAISE EXCEPTION 'You can''t book your own session' USING ERRCODE = 'P0001';

  END IF;

  IF o.is_free OR coalesce(o.price, 0) <= 0 THEN

    RAISE EXCEPTION 'This session is free: book it without checkout' USING ERRCODE = 'P0001';

  END IF;

  SELECT p.mentor_payout INTO payout FROM public.tier_session_price(o.mentor_id, o.duration_minutes) p;

  IF payout IS NULL THEN

    RAISE EXCEPTION 'This session isn''t available to book' USING ERRCODE = 'P0001';

  END IF;

  -- A checkout the mentee abandoned for this exact time no longer blocks them.

  DELETE FROM public.slot_holds h

   WHERE h.mentee_id = _user_id AND h.mentor_id = o.mentor_id AND h.scheduled_at = _scheduled_at;

  IF NOT EXISTS (

    SELECT 1 FROM public.mentor_open_slots(o.id, (_scheduled_at AT TIME ZONE 'Asia/Kolkata')::date, 1, NULL) s WHERE s.starts_at = _scheduled_at

  ) THEN

    RAISE EXCEPTION 'That time is no longer available. Please pick another.' USING ERRCODE = '23P01';

  END IF;

  RETURN QUERY SELECT o.mentor_id, coalesce(nullif(o.title, ''), 'Mentorship session'), o.duration_minutes, o.price, payout;

END;

$function$;
REVOKE ALL ON FUNCTION public.prepare_paid_session(uuid,uuid,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_paid_session(uuid,uuid,timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_session_overlap()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  new_end timestamptz;
BEGIN
  IF NEW.status <> 'booked' THEN
    RETURN NEW;
  END IF;

  new_end := NEW.scheduled_at + (NEW.duration_minutes || ' minutes')::interval;

  -- Mentor overlap
  IF EXISTS (
    SELECT 1 FROM public.sessions s
    WHERE s.id <> NEW.id
      AND s.mentor_id = NEW.mentor_id
      AND s.status = 'booked'
      AND s.scheduled_at < new_end
      AND (s.scheduled_at + (s.duration_minutes || ' minutes')::interval) > NEW.scheduled_at
  ) THEN
    RAISE EXCEPTION 'Mentor already has a booked session overlapping this time slot' USING ERRCODE = '23P01';
  END IF;

  -- Mentee overlap
  IF EXISTS (
    SELECT 1 FROM public.sessions s
    WHERE s.id <> NEW.id
      AND s.mentee_id = NEW.mentee_id
      AND s.status = 'booked'
      AND s.scheduled_at < new_end
      AND (s.scheduled_at + (s.duration_minutes || ' minutes')::interval) > NEW.scheduled_at
  ) THEN
    RAISE EXCEPTION 'You already have a booked session overlapping this time slot' USING ERRCODE = '23P01';
  END IF;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.prevent_session_overlap() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.prevent_session_overlap() TO service_role;

CREATE OR REPLACE FUNCTION public.refund_on_session_cancel()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  p public.payments%ROWTYPE;

  label text;

BEGIN

  IF NEW.status <> 'cancelled' OR coalesce(NEW.cancellation_reason, '') = 'Rescheduled' THEN

    RETURN NEW;

  END IF;

  IF NEW.series_id IS NOT NULL THEN

    SELECT * INTO p FROM public.payments

     WHERE kind = 'course' AND status = 'paid' AND payload->>'series_id' = NEW.series_id::text

     LIMIT 1;

  ELSE

    SELECT * INTO p FROM public.payments WHERE kind = 'session' AND status = 'paid' AND session_id = NEW.id LIMIT 1;

  END IF;

  IF p.id IS NULL THEN

    RETURN NEW; -- free, or booked with a plan's free session

  END IF;

  label := coalesce(nullif(NEW.title, ''), 'Session') || ' on ' || to_char(NEW.scheduled_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY');

  IF NEW.series_id IS NOT NULL THEN

    PERFORM public.request_refund(p.id, NEW.id, p.amount / greatest(coalesce(NEW.series_total, 1), 1),

      'Cancelled session ' || coalesce(NEW.series_index, 1) || ' of ' || coalesce(NEW.series_total, 1) || ': ' || label);

  ELSE

    PERFORM public.request_refund(p.id, NEW.id, p.amount, 'Cancelled session: ' || label);

  END IF;

  RETURN NEW;

END;

$function$;
REVOKE ALL ON FUNCTION public.refund_on_session_cancel() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.refund_on_session_cancel() TO service_role;

CREATE OR REPLACE FUNCTION public.set_offering_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  grid_price numeric;

BEGIN

  IF NEW.duration_minutes NOT IN (15, 30, 45, 60, 90) THEN

    RAISE EXCEPTION 'Session length must be 15, 30, 45, 60 or 90 minutes' USING ERRCODE = '23514';

  END IF;

  NEW.currency := 'INR';

  NEW.session_count := coalesce(NEW.session_count, 1);

  IF NEW.session_count > 1 THEN

    NEW.plus_eligible := false; -- a plan's free sessions don't cover courses

  END IF;

  IF NEW.is_free THEN

    NEW.price := 0;

    RETURN NEW;

  END IF;

  SELECT p.price INTO grid_price FROM public.tier_session_price(NEW.mentor_id, NEW.duration_minutes) p;

  IF grid_price IS NULL THEN

    RAISE EXCEPTION 'No session price is set for this mentor''s tier and length' USING ERRCODE = 'P0001';

  END IF;

  NEW.price := grid_price * NEW.session_count;

  RETURN NEW;

END;

$function$;
REVOKE ALL ON FUNCTION public.set_offering_price() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_offering_price() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_offering_price() TO anon;
GRANT EXECUTE ON FUNCTION public.set_offering_price() TO service_role;
GRANT EXECUTE ON FUNCTION public.set_offering_price() TO PUBLIC;

CREATE OR REPLACE FUNCTION public.sync_refund_earnings()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  reg uuid;

  ids uuid[];

BEGIN

  IF NEW.status <> 'refunded' THEN

    RETURN NEW;

  END IF;

  IF NEW.kind = 'session' AND NEW.session_id IS NOT NULL THEN

    PERFORM public.reverse_earnings(ARRAY[NEW.session_id], ARRAY['paid_session']);

  ELSIF NEW.kind = 'course' AND nullif(NEW.payload->>'series_id', '') IS NOT NULL THEN

    SELECT array_agg(s.id) INTO ids FROM public.sessions s WHERE s.series_id = (NEW.payload->>'series_id')::uuid;

    IF ids IS NOT NULL THEN

      PERFORM public.reverse_earnings(ids, ARRAY['paid_session']);

    END IF;

  ELSIF NEW.kind = 'event' THEN

    reg := nullif(NEW.payload ->> 'registration_id', '')::uuid;

    IF reg IS NOT NULL THEN

      PERFORM public.reverse_earnings(ARRAY[reg], ARRAY['paid_event']);

    END IF;

  END IF;

  RETURN NEW;

END;

$function$;
REVOKE ALL ON FUNCTION public.sync_refund_earnings() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_refund_earnings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_refund_earnings() TO anon;
GRANT EXECUTE ON FUNCTION public.sync_refund_earnings() TO service_role;
GRANT EXECUTE ON FUNCTION public.sync_refund_earnings() TO PUBLIC;
