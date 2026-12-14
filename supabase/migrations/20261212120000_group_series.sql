-- Fixed-schedule group series. Decided 2026-12-10.
--
-- A group is a multi-session offering whose dates the mentor sets (e.g. Mon and Wed at 5 PM, 4 weeks), for any
-- number of invited mentees. It's always invite only and reuses courses' series columns, checkout and refunds.
--
--   mentorship_offerings.schedule_mode          'mentee_picks' (a course or single session, as before) or 'fixed'
--                                               (a group). A group is forced to invite only and can't use a
--                                               plan's free sessions; session_count = its number of dates.
--   offering_schedule                           a group's dates (at most 10), one shared meeting link.
--   sessions.schedule_id                        each member's own session row for a date, so reminders, ratings and
--                                               attendance stay per mentee. Members of one date don't count as
--                                               clashing with each other (prevent_session_overlap), and a date
--                                               blocks the mentor's time even before anyone joins (mentor_open_slots).
--   preview_group_schedule() / set_group_schedule()
--                                               the mentor checks dates against their calendar, then saves them
--                                               (only until the first mentee joins).
--   group_schedule()                            the dates, for the mentor or an invited mentee (with their clashes).
--   join_group()                                a free group, as the signed-in mentee: every upcoming date.
--   prepare_paid_group() / complete_paid_group()
--                                               a paid group through checkout (payments.kind 'group'): the price a
--                                               session × the upcoming dates; the mentor earns the tier payout for
--                                               each member's session.
--   move_group_date() / cancel_group_date() / remove_group_member() / cancel_group_rest()
--                                               the mentor's (or an admin's) changes. Cancelled paid sessions go to
--                                               Refunds to approve. Past and completed sessions are never changed.
--                                               offering_schedule.email_pending tells send-group-email to write to
--                                               the group (in batches).
--
-- Rollback: supabase/rollbacks/20261212120000_group_series.sql

-- --- Offerings -------------------------------------------------------------------------------------------------

ALTER TABLE public.mentorship_offerings ADD COLUMN IF NOT EXISTS schedule_mode text NOT NULL DEFAULT 'mentee_picks';
ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_schedule_mode_check;
ALTER TABLE public.mentorship_offerings
  ADD CONSTRAINT mentorship_offerings_schedule_mode_check CHECK (schedule_mode IN ('mentee_picks', 'fixed'));

CREATE OR REPLACE FUNCTION public.set_offering_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  grid_price numeric;
BEGIN
  IF NEW.duration_minutes NOT IN (15, 30, 45, 60, 90) THEN
    RAISE EXCEPTION 'Session length must be 15, 30, 45, 60 or 90 minutes' USING ERRCODE = '23514';
  END IF;
  NEW.currency := 'INR';
  NEW.session_count := coalesce(NEW.session_count, 1);
  NEW.schedule_mode := coalesce(NEW.schedule_mode, 'mentee_picks');
  IF NEW.schedule_mode = 'fixed' THEN
    NEW.visibility := 'invite_only'; -- groups are always by invitation
  END IF;
  IF NEW.session_count > 1 OR NEW.schedule_mode = 'fixed' THEN
    NEW.plus_eligible := false; -- a plan's free sessions don't cover courses or groups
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
$$;

-- Moving an offering between "mentees pick" and "fixed" is only allowed while no one has booked it.
CREATE OR REPLACE FUNCTION public.guard_schedule_mode_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.schedule_mode IS DISTINCT FROM OLD.schedule_mode
     AND EXISTS (SELECT 1 FROM public.sessions s WHERE s.offering_id = NEW.id) THEN
    RAISE EXCEPTION 'This offering already has bookings, so it can''t switch between a course and a group. Create a new offering instead.'
      USING ERRCODE = 'P0001';
  END IF;
  IF NEW.schedule_mode = 'fixed' AND NEW.session_count IS DISTINCT FROM OLD.session_count
     AND EXISTS (SELECT 1 FROM public.sessions s WHERE s.offering_id = NEW.id AND s.schedule_id IS NOT NULL) THEN
    NEW.session_count := OLD.session_count; -- a group's count follows its dates once people have joined
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_schedule_mode_change() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS guard_schedule_mode_change ON public.mentorship_offerings;
CREATE TRIGGER guard_schedule_mode_change BEFORE UPDATE ON public.mentorship_offerings
  FOR EACH ROW EXECUTE FUNCTION public.guard_schedule_mode_change();

-- --- A group's dates -------------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.offering_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL REFERENCES public.mentorship_offerings(id) ON DELETE CASCADE,
  idx smallint NOT NULL,
  starts_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  meeting_url text NOT NULL,
  previous_starts_at timestamptz,
  email_pending text CHECK (email_pending IN ('moved', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offering_id, idx)
);
CREATE INDEX IF NOT EXISTS offering_schedule_starts_idx ON public.offering_schedule (starts_at) WHERE status = 'scheduled';

ALTER TABLE public.offering_schedule ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Mentors read their group dates" ON public.offering_schedule;
CREATE POLICY "Mentors read their group dates" ON public.offering_schedule
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.mentorship_offerings o WHERE o.id = offering_id AND o.mentor_id = auth.uid())
         OR public.has_role(auth.uid(), 'admin'::public.app_role));
-- Changes only through the functions below.

ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS schedule_id uuid REFERENCES public.offering_schedule(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS sessions_schedule_idx ON public.sessions (schedule_id) WHERE schedule_id IS NOT NULL;

-- One booked session per mentor and start time, except a group date's members (they share it); one booked
-- session per member and group date.
DROP INDEX IF EXISTS public.sessions_mentor_slot_unique;
CREATE UNIQUE INDEX sessions_mentor_slot_unique ON public.sessions (mentor_id, scheduled_at)
  WHERE status = 'booked' AND schedule_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sessions_group_member_unique ON public.sessions (schedule_id, mentee_id)
  WHERE status = 'booked' AND schedule_id IS NOT NULL;

-- Members of the same group date share the mentor's time; a group date blocks it for everything else.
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

  -- Mentor overlap (other members of the same group date don't count)
  IF EXISTS (
    SELECT 1 FROM public.sessions s
    WHERE s.id <> NEW.id
      AND s.mentor_id = NEW.mentor_id
      AND s.status = 'booked'
      AND (NEW.schedule_id IS NULL OR s.schedule_id IS DISTINCT FROM NEW.schedule_id)
      AND s.scheduled_at < new_end
      AND (s.scheduled_at + (s.duration_minutes || ' minutes')::interval) > NEW.scheduled_at
  ) THEN
    RAISE EXCEPTION 'Mentor already has a booked session overlapping this time slot' USING ERRCODE = '23P01';
  END IF;

  -- The mentor's group dates (even before anyone has joined)
  IF EXISTS (
    SELECT 1 FROM public.offering_schedule g
    JOIN public.mentorship_offerings o ON o.id = g.offering_id
    WHERE o.mentor_id = NEW.mentor_id
      AND o.status <> 'archived'
      AND g.status = 'scheduled'
      AND g.id IS DISTINCT FROM NEW.schedule_id
      AND g.starts_at < new_end
      AND g.starts_at + make_interval(mins => o.duration_minutes) > NEW.scheduled_at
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

-- Open times also leave out the mentor's group dates.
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
    UNION ALL
    SELECT g.starts_at, g.starts_at + make_interval(mins => go.duration_minutes)
    FROM public.offering_schedule g
    JOIN public.mentorship_offerings go ON go.id = g.offering_id
    WHERE go.mentor_id = o.mentor_id AND go.status <> 'archived' AND g.status = 'scheduled' AND g.starts_at > now()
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

-- What else the mentor has at a time (a readable reason, or NULL): booked sessions, events and other group dates.
-- _offering_id's own group dates and members are left out.
CREATE OR REPLACE FUNCTION public.mentor_busy_reason(_mentor_id uuid, _starts timestamptz, _minutes integer, _offering_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  tz constant text := 'Asia/Kolkata';
  _ends timestamptz := _starts + make_interval(mins => _minutes);
  what text;
BEGIN
  SELECT coalesce(nullif(s.title, ''), 'A session') || ' with ' || coalesce(u.full_name, 'a mentee') INTO what
  FROM public.sessions s LEFT JOIN public.users u ON u.id = s.mentee_id
  WHERE s.mentor_id = _mentor_id AND s.status = 'booked' AND s.offering_id IS DISTINCT FROM _offering_id
    AND s.scheduled_at < _ends AND s.scheduled_at + make_interval(mins => s.duration_minutes) > _starts
  LIMIT 1;
  IF what IS NOT NULL THEN RETURN what; END IF;

  SELECT 'Group: ' || coalesce(nullif(o.title, ''), 'another group') INTO what
  FROM public.offering_schedule g JOIN public.mentorship_offerings o ON o.id = g.offering_id
  WHERE o.mentor_id = _mentor_id AND o.id <> _offering_id AND o.status <> 'archived' AND g.status = 'scheduled'
    AND g.starts_at < _ends AND g.starts_at + make_interval(mins => o.duration_minutes) > _starts
  LIMIT 1;
  IF what IS NOT NULL THEN RETURN what; END IF;

  SELECT 'Event: ' || coalesce(nullif(ep.title, ''), 'your event') INTO what
  FROM public.events_programs ep
  WHERE ep.created_by = _mentor_id AND ep.status IN ('upcoming', 'ongoing') AND (
    ((ep.sessions IS NULL OR jsonb_typeof(ep.sessions) <> 'array' OR jsonb_array_length(ep.sessions) = 0)
      AND ep.start_date < _ends AND ep.end_date > _starts)
    OR (jsonb_typeof(ep.sessions) = 'array' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(ep.sessions) e
      WHERE ((e->>'date') || ' ' || (e->>'start_time') || ':00 ' || tz)::timestamptz < _ends
        AND ((e->>'date') || ' ' || (e->>'end_time') || ':00 ' || tz)::timestamptz > _starts)))
  LIMIT 1;
  RETURN what;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.mentor_busy_reason(uuid, timestamptz, integer, uuid) FROM public, anon, authenticated;

-- The signed-in mentor's own group offering (or any, for an admin). Raises otherwise.
CREATE OR REPLACE FUNCTION public.my_group_offering(_offering_id uuid)
RETURNS public.mentorship_offerings
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  o public.mentorship_offerings%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.mentorship_offerings WHERE id = _offering_id;
  IF uid IS NULL OR o.id IS NULL OR (o.mentor_id <> uid AND NOT public.has_role(uid, 'admin'::public.app_role)) THEN
    RAISE EXCEPTION 'Offering not found' USING ERRCODE = 'P0002';
  END IF;
  IF o.schedule_mode <> 'fixed' THEN
    RAISE EXCEPTION 'This offering isn''t a group with fixed dates' USING ERRCODE = 'P0001';
  END IF;
  RETURN o;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.my_group_offering(uuid) FROM public, anon, authenticated;

-- Checks dates before saving: each with what else is at that time (or NULL) and whether it's in the past.
CREATE OR REPLACE FUNCTION public.preview_group_schedule(_offering_id uuid, _dates timestamptz[])
RETURNS TABLE (starts_at timestamptz, clash text, in_past boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE := public.my_group_offering(_offering_id);
BEGIN
  RETURN QUERY
  SELECT d, public.mentor_busy_reason(o.mentor_id, d, o.duration_minutes, o.id), d <= now()
  FROM (SELECT DISTINCT unnest(_dates) AS d) x
  WHERE d IS NOT NULL
  ORDER BY d;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.preview_group_schedule(uuid, timestamptz[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.preview_group_schedule(uuid, timestamptz[]) TO authenticated;

-- Saves a group's dates (replacing any earlier ones). Only until the first mentee joins; after that the mentor
-- moves or cancels single dates.
CREATE OR REPLACE FUNCTION public.set_group_schedule(_offering_id uuid, _dates timestamptz[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE := public.my_group_offering(_offering_id);
  sorted timestamptz[];
  n integer;
  i integer;
  link text;
  busy text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.sessions s WHERE s.offering_id = o.id AND s.schedule_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Mentees have already joined this group. Move or cancel single dates instead.' USING ERRCODE = 'P0001';
  END IF;
  SELECT array_agg(DISTINCT d ORDER BY d) INTO sorted FROM unnest(_dates) d WHERE d IS NOT NULL;
  n := coalesce(array_length(sorted, 1), 0);
  IF n < 1 OR n > 10 THEN
    RAISE EXCEPTION 'A group has between 1 and 10 dates' USING ERRCODE = 'P0001';
  END IF;
  IF sorted[1] <= now() THEN
    RAISE EXCEPTION 'Every date must be in the future' USING ERRCODE = 'P0001';
  END IF;
  IF sorted[n] > now() + interval '365 days' THEN
    RAISE EXCEPTION 'Every date must be within the next year' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(o.mentor_id::text, 0));
  FOR i IN 1 .. n LOOP
    IF i > 1 AND sorted[i] < sorted[i - 1] + make_interval(mins => o.duration_minutes) THEN
      RAISE EXCEPTION 'Two of the dates overlap (%). Space them at least % minutes apart.',
        to_char(sorted[i] AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM'), o.duration_minutes USING ERRCODE = 'P0001';
    END IF;
    busy := public.mentor_busy_reason(o.mentor_id, sorted[i], o.duration_minutes, o.id);
    IF busy IS NOT NULL THEN
      RAISE EXCEPTION 'You already have something on % (%). Skip or move that date.',
        to_char(sorted[i] AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM'), busy USING ERRCODE = '23P01';
    END IF;
  END LOOP;

  SELECT g.meeting_url INTO link FROM public.offering_schedule g WHERE g.offering_id = o.id LIMIT 1;
  IF link IS NULL THEN
    SELECT nullif(btrim(mp.default_meeting_url), '') INTO link FROM public.mentor_profiles mp WHERE mp.user_id = o.mentor_id;
    link := coalesce(link, 'https://meet.jit.si/mentorle-group-' || gen_random_uuid());
  END IF;
  DELETE FROM public.offering_schedule WHERE offering_id = o.id;
  INSERT INTO public.offering_schedule (offering_id, idx, starts_at, meeting_url)
  SELECT o.id, k, sorted[k], link FROM generate_series(1, n) AS gs(k);
  UPDATE public.mentorship_offerings SET session_count = n, updated_at = now() WHERE id = o.id;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.set_group_schedule(uuid, timestamptz[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_group_schedule(uuid, timestamptz[]) TO authenticated;

-- A group's dates for the mentor, an admin or an invited mentee. For a mentee: whether they've joined and
-- whether they have another session at that time (told before paying). Join links only for the mentor/admin.
CREATE OR REPLACE FUNCTION public.group_schedule(_offering_id uuid)
RETURNS TABLE (schedule_id uuid, idx smallint, starts_at timestamptz, duration_minutes integer, status text,
               members integer, joined boolean, my_clash boolean, meeting_url text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  o public.mentorship_offerings%ROWTYPE;
  manager boolean;
BEGIN
  SELECT * INTO o FROM public.mentorship_offerings WHERE id = _offering_id AND schedule_mode = 'fixed';
  IF uid IS NULL OR o.id IS NULL THEN
    RAISE EXCEPTION 'Group not found' USING ERRCODE = 'P0002';
  END IF;
  manager := o.mentor_id = uid OR public.has_role(uid, 'admin'::public.app_role);
  IF NOT manager AND NOT EXISTS (
    SELECT 1 FROM public.offering_invites i WHERE i.offering_id = o.id AND i.mentee_id = uid AND i.status <> 'revoked'
  ) THEN
    RAISE EXCEPTION 'Group not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
  SELECT g.id, g.idx, g.starts_at, o.duration_minutes, g.status,
         (SELECT count(*)::integer FROM public.sessions s WHERE s.schedule_id = g.id AND s.status IN ('booked', 'completed', 'no_show')),
         EXISTS (SELECT 1 FROM public.sessions s WHERE s.schedule_id = g.id AND s.mentee_id = uid AND s.status IN ('booked', 'completed', 'no_show')),
         (NOT manager) AND EXISTS (
           SELECT 1 FROM public.sessions s
           WHERE s.mentee_id = uid AND s.status = 'booked' AND s.schedule_id IS DISTINCT FROM g.id
             AND s.scheduled_at < g.starts_at + make_interval(mins => o.duration_minutes)
             AND s.scheduled_at + make_interval(mins => s.duration_minutes) > g.starts_at),
         CASE WHEN manager THEN g.meeting_url END
  FROM public.offering_schedule g
  WHERE g.offering_id = o.id
  ORDER BY g.idx;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.group_schedule(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.group_schedule(uuid) TO authenticated;

-- The checks shared by joining a free group and paying for one. Returns the offering; raises a readable error.
CREATE OR REPLACE FUNCTION public.check_group_join(_user_id uuid, _offering_id uuid)
RETURNS public.mentorship_offerings
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE;
BEGIN
  IF NOT public.has_role(_user_id, 'mentee'::public.app_role) THEN
    RAISE EXCEPTION 'Only mentee accounts can book sessions' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mentee_profiles WHERE user_id = _user_id AND onboarded_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Finish your profile before booking' USING ERRCODE = 'P0001';
  END IF;
  SELECT off.* INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  JOIN public.users u ON u.id = off.mentor_id
  WHERE off.id = _offering_id AND off.status = 'active' AND off.schedule_mode = 'fixed' AND mp.is_active AND NOT u.is_disabled;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'This group isn''t open to join' USING ERRCODE = 'P0001';
  END IF;
  IF o.mentor_id = _user_id THEN
    RAISE EXCEPTION 'You can''t join your own group' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.offering_invites i WHERE i.offering_id = o.id AND i.mentee_id = _user_id AND i.status <> 'revoked'
  ) THEN
    RAISE EXCEPTION 'This group is by invitation only' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.sessions s JOIN public.offering_schedule g ON g.id = s.schedule_id
    WHERE g.offering_id = o.id AND s.mentee_id = _user_id AND s.status IN ('booked', 'completed', 'no_show')
  ) THEN
    RAISE EXCEPTION 'You''ve already joined this group' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.offering_schedule g WHERE g.offering_id = o.id AND g.status = 'scheduled' AND g.starts_at > now()) THEN
    RAISE EXCEPTION 'This group has no upcoming dates' USING ERRCODE = 'P0001';
  END IF;
  RETURN o;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.check_group_join(uuid, uuid) FROM public, anon, authenticated;

-- Books one mentee into every upcoming date of a group (shared by join_group and complete_paid_group).
CREATE OR REPLACE FUNCTION public.add_group_member(_user_id uuid, _offering_id uuid, _schedule_ids uuid[], _notes text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE;
  series uuid := gen_random_uuid();
  n integer;
BEGIN
  SELECT * INTO o FROM public.mentorship_offerings WHERE id = _offering_id;
  SELECT count(*) INTO n FROM public.offering_schedule g
  WHERE g.offering_id = o.id AND g.id = ANY (_schedule_ids) AND g.status = 'scheduled' AND g.starts_at > now();
  IF n = 0 THEN
    RAISE EXCEPTION 'This group has no upcoming dates' USING ERRCODE = 'P0001';
  END IF;
  -- prevent_session_overlap refuses a date the mentee already has something at.
  INSERT INTO public.sessions (mentor_id, mentee_id, scheduled_at, duration_minutes, status, title, topic, mentee_notes,
                               meeting_url, offering_id, series_id, series_index, series_total, schedule_id)
  SELECT o.mentor_id, _user_id, g.starts_at, o.duration_minutes, 'booked', coalesce(nullif(o.title, ''), 'Group session'), '',
         left(btrim(coalesce(_notes, '')), 2000), g.meeting_url, o.id, series,
         row_number() OVER (ORDER BY g.starts_at), n, g.id
  FROM public.offering_schedule g
  WHERE g.offering_id = o.id AND g.id = ANY (_schedule_ids) AND g.status = 'scheduled' AND g.starts_at > now()
  ORDER BY g.starts_at;
  RETURN series;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.add_group_member(uuid, uuid, uuid[], text) FROM public, anon, authenticated;

-- A free group, joined by the signed-in mentee. Returns their sessions in order.
CREATE OR REPLACE FUNCTION public.join_group(_offering_id uuid, _notes text DEFAULT '')
RETURNS TABLE (session_id uuid, scheduled_at timestamptz, series_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  o public.mentorship_offerings%ROWTYPE;
  series uuid;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Log in to join' USING ERRCODE = '42501';
  END IF;
  o := public.check_group_join(uid, _offering_id);
  IF NOT o.is_free AND coalesce(o.price, 0) > 0 THEN
    RAISE EXCEPTION 'This is a paid group: join it through checkout' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text || o.id::text, 0));
  series := public.add_group_member(uid, o.id,
    ARRAY(SELECT g.id FROM public.offering_schedule g WHERE g.offering_id = o.id), _notes);
  RETURN QUERY SELECT s.id, s.scheduled_at, s.series_id FROM public.sessions s WHERE s.series_id = series ORDER BY s.series_index;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.join_group(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.join_group(uuid, text) TO authenticated;

-- Checkout for a paid group (cashfree-create-order, as the system): the price a session × the upcoming dates,
-- and the mentor's payout a session. Fails when the mentee has something else at one of the dates.
CREATE OR REPLACE FUNCTION public.prepare_paid_group(_user_id uuid, _offering_id uuid)
RETURNS TABLE (mentor_id uuid, title text, duration_minutes integer, session_count integer, price numeric,
               mentor_payout numeric, schedule_ids uuid[], slots timestamptz[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE := public.check_group_join(_user_id, _offering_id);
  payout numeric;
  ids uuid[];
  times timestamptz[];
  n integer;
  clash timestamptz;
BEGIN
  IF o.is_free OR coalesce(o.price, 0) <= 0 THEN
    RAISE EXCEPTION 'This group is free: join it without checkout' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.mentor_payout INTO payout FROM public.tier_session_price(o.mentor_id, o.duration_minutes) p;
  IF payout IS NULL THEN
    RAISE EXCEPTION 'This group isn''t open to join' USING ERRCODE = 'P0001';
  END IF;
  SELECT array_agg(g.id ORDER BY g.starts_at), array_agg(g.starts_at ORDER BY g.starts_at) INTO ids, times
  FROM public.offering_schedule g WHERE g.offering_id = o.id AND g.status = 'scheduled' AND g.starts_at > now();
  n := array_length(ids, 1);
  SELECT g.starts_at INTO clash
  FROM public.offering_schedule g
  JOIN public.sessions s ON s.mentee_id = _user_id AND s.status = 'booked'
    AND s.scheduled_at < g.starts_at + make_interval(mins => o.duration_minutes)
    AND s.scheduled_at + make_interval(mins => s.duration_minutes) > g.starts_at
  WHERE g.id = ANY (ids)
  ORDER BY g.starts_at LIMIT 1;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'You already have a session on % at that time. Ask your mentor about it before joining.',
      to_char(clash AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM') USING ERRCODE = '23P01';
  END IF;
  RETURN QUERY SELECT o.mentor_id, coalesce(nullif(o.title, ''), 'Group'), o.duration_minutes, n,
    round(o.price / greatest(o.session_count, 1), 2) * n, payout, ids, times;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.prepare_paid_group(uuid, uuid) FROM public, anon, authenticated;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_kind_check
  CHECK (kind = ANY (ARRAY['session', 'event', 'addon', 'subscription', 'membership', 'order', 'course', 'group']));

-- Books a paid group once the payment is confirmed. Idempotent. Dates cancelled while they paid are refunded
-- (on the admins' list); if a date clashes, nothing is booked and the whole payment goes on the list.
CREATE OR REPLACE FUNCTION public.complete_paid_group(_payment_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p public.payments%ROWTYPE;
  c jsonb;
  o public.mentorship_offerings%ROWTYPE;
  ids uuid[];
  series uuid;
  first_id uuid;
  booked integer;
  paid_for integer;
  per numeric;
  gross numeric;
  payout numeric;
BEGIN
  SELECT * INTO p FROM public.payments WHERE id = _payment_id FOR UPDATE;
  IF p.id IS NULL OR p.kind <> 'group' OR p.status <> 'paid' THEN
    RAISE EXCEPTION 'Payment % is not a paid group', _payment_id;
  END IF;
  IF p.session_id IS NOT NULL OR coalesce((p.payload->>'needs_refund')::boolean, false) THEN
    RETURN p.session_id;
  END IF;
  c := p.payload->'group';
  SELECT * INTO o FROM public.mentorship_offerings WHERE id = (c->>'offering_id')::uuid;
  ids := ARRAY(SELECT jsonb_array_elements_text(c->'schedule_ids')::uuid);
  paid_for := coalesce(array_length(ids, 1), 0);
  BEGIN
    series := public.add_group_member(p.user_id, o.id, ids, c->>'notes');
  EXCEPTION WHEN exclusion_violation OR unique_violation OR raise_exception THEN
    UPDATE public.payments
       SET payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('needs_refund', true, 'refund_reason', 'The group couldn''t be joined after the payment'),
           updated_at = now()
     WHERE id = p.id;
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (p.user_id, 'Booking couldn''t be completed',
            'We couldn''t add you to the group, so nothing was booked. Your payment of ₹' || p.amount || ' will be refunded.',
            'payment_refund_needed');
    RETURN NULL;
  END;

  SELECT s.id INTO first_id FROM public.sessions s WHERE s.series_id = series ORDER BY s.series_index LIMIT 1;
  SELECT count(*) INTO booked FROM public.sessions s WHERE s.series_id = series;
  UPDATE public.payments
     SET session_id = first_id, payload = payload || jsonb_build_object('series_id', series), updated_at = now()
   WHERE id = p.id;
  gross := round(coalesce((p.payload->>'original_amount')::numeric, p.amount) / greatest(paid_for, 1), 2);
  payout := (p.payload->>'mentor_payout')::numeric;
  INSERT INTO public.mentor_earnings (mentor_id, source, reference_id, gross_amount, fee_amount, net_amount)
  SELECT o.mentor_id, 'paid_session', s.id, gross, gross - payout, payout
  FROM public.sessions s WHERE s.series_id = series;
  IF booked < paid_for THEN
    -- Dates the mentor cancelled while they paid: their share goes on the refund list.
    per := round(p.amount / greatest(paid_for, 1), 2);
    PERFORM public.request_refund(p.id, NULL, per * (paid_for - booked),
      (paid_for - booked) || ' group date(s) cancelled before the payment completed: ' || coalesce(nullif(o.title, ''), 'Group'));
  END IF;
  RETURN first_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.complete_paid_group(uuid) FROM public, anon, authenticated;

-- A group member's paid sessions: the series_total of their own booking shares the payment, like a course.
CREATE OR REPLACE FUNCTION public.refund_on_session_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p public.payments%ROWTYPE;
  label text;
BEGIN
  IF NEW.status <> 'cancelled' OR coalesce(NEW.cancellation_reason, '') = 'Rescheduled' THEN
    RETURN NEW;
  END IF;
  IF NEW.series_id IS NOT NULL THEN
    SELECT * INTO p FROM public.payments
     WHERE kind IN ('course', 'group') AND status = 'paid' AND payload->>'series_id' = NEW.series_id::text
     LIMIT 1;
  ELSE
    SELECT * INTO p FROM public.payments WHERE kind = 'session' AND status = 'paid' AND session_id = NEW.id LIMIT 1;
  END IF;
  IF p.id IS NULL THEN
    RETURN NEW; -- free, or booked with a plan's free session
  END IF;
  label := coalesce(nullif(NEW.title, ''), 'Session') || ' on ' || to_char(NEW.scheduled_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY');
  IF NEW.series_id IS NOT NULL THEN
    PERFORM public.request_refund(p.id, NEW.id, round(p.amount / greatest(coalesce(NEW.series_total, 1), 1), 2),
      'Cancelled session ' || coalesce(NEW.series_index, 1) || ' of ' || coalesce(NEW.series_total, 1) || ': ' || label);
  ELSE
    PERFORM public.request_refund(p.id, NEW.id, p.amount, 'Cancelled session: ' || label);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.refund_on_session_cancel() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_refund_earnings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  reg uuid;
  ids uuid[];
BEGIN
  IF NEW.status <> 'refunded' THEN
    RETURN NEW;
  END IF;
  IF NEW.kind = 'session' AND NEW.session_id IS NOT NULL THEN
    PERFORM public.reverse_earnings(ARRAY[NEW.session_id], ARRAY['paid_session']);
  ELSIF NEW.kind IN ('course', 'group') AND nullif(NEW.payload->>'series_id', '') IS NOT NULL THEN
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
$$;

-- A group (like a course) can't be booked one session at a time, or through the course picker.
CREATE OR REPLACE FUNCTION public.guard_course_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.offering_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.schedule_id IS NULL
     AND EXISTS (SELECT 1 FROM public.mentorship_offerings o WHERE o.id = NEW.offering_id AND o.schedule_mode = 'fixed') THEN
    RAISE EXCEPTION 'This group has fixed dates: join it from your invitation' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.series_id IS NULL
     AND EXISTS (SELECT 1 FROM public.mentorship_offerings o WHERE o.id = NEW.offering_id AND o.session_count > 1) THEN
    RAISE EXCEPTION 'This is a course: book all of its sessions together' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

-- --- The mentor's changes --------------------------------------------------------------------------------------

-- Moves one date for the whole group (every member's session moves with it).
CREATE OR REPLACE FUNCTION public.move_group_date(_schedule_id uuid, _starts_at timestamptz)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  g public.offering_schedule%ROWTYPE;
  o public.mentorship_offerings%ROWTYPE;
  busy text;
  clashes integer;
  group_title text;
BEGIN
  SELECT * INTO g FROM public.offering_schedule WHERE id = _schedule_id FOR UPDATE;
  IF g.id IS NULL THEN
    RAISE EXCEPTION 'Date not found' USING ERRCODE = 'P0002';
  END IF;
  o := public.my_group_offering(g.offering_id);
  IF g.status <> 'scheduled' OR g.starts_at <= now() THEN
    RAISE EXCEPTION 'Only upcoming dates can be moved' USING ERRCODE = 'P0001';
  END IF;
  IF _starts_at IS NULL OR _starts_at <= now() THEN
    RAISE EXCEPTION 'Pick a time in the future' USING ERRCODE = 'P0001';
  END IF;
  IF _starts_at > now() + interval '365 days' THEN
    RAISE EXCEPTION 'Pick a time within the next year' USING ERRCODE = 'P0001';
  END IF;
  IF _starts_at = g.starts_at THEN
    RAISE EXCEPTION 'That''s the current time. Pick a different one.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(o.mentor_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.offering_schedule x
    WHERE x.offering_id = o.id AND x.id <> g.id AND x.status = 'scheduled'
      AND x.starts_at < _starts_at + make_interval(mins => o.duration_minutes)
      AND x.starts_at + make_interval(mins => o.duration_minutes) > _starts_at
  ) THEN
    RAISE EXCEPTION 'That overlaps another date of this group' USING ERRCODE = 'P0001';
  END IF;
  busy := public.mentor_busy_reason(o.mentor_id, _starts_at, o.duration_minutes, o.id);
  IF busy IS NOT NULL THEN
    RAISE EXCEPTION 'You already have something at that time (%)', busy USING ERRCODE = '23P01';
  END IF;
  SELECT count(DISTINCT s.mentee_id) INTO clashes
  FROM public.sessions s
  JOIN public.sessions other ON other.mentee_id = s.mentee_id AND other.status = 'booked' AND other.id <> s.id
    AND other.scheduled_at < _starts_at + make_interval(mins => o.duration_minutes)
    AND other.scheduled_at + make_interval(mins => other.duration_minutes) > _starts_at
  WHERE s.schedule_id = g.id AND s.status = 'booked';
  IF clashes > 0 THEN
    RAISE EXCEPTION '% of the group already % another session at that time. Pick a different time.',
      clashes, CASE WHEN clashes = 1 THEN 'mentee has' ELSE 'mentees have' END USING ERRCODE = '23P01';
  END IF;

  UPDATE public.offering_schedule
     SET previous_starts_at = g.starts_at, starts_at = _starts_at, email_pending = 'moved', updated_at = now()
   WHERE id = g.id;
  UPDATE public.sessions
     SET scheduled_at = _starts_at, previous_scheduled_at = g.starts_at, rescheduled_at = now(), reminder_sent_at = NULL
   WHERE schedule_id = g.id AND status = 'booked';

  group_title := coalesce(nullif(o.title, ''), 'Group session');
  INSERT INTO public.notifications (user_id, title, message, type)
  SELECT s.mentee_id, 'Session Rescheduled',
         '"' || group_title || '" moved to ' || to_char(_starts_at AT TIME ZONE 'Asia/Kolkata', 'Mon DD, YYYY at HH12:MI AM')
           || ' IST (was ' || to_char(g.starts_at AT TIME ZONE 'Asia/Kolkata', 'Mon DD, YYYY at HH12:MI AM') || ').',
         'session_rescheduled'
  FROM public.sessions s WHERE s.schedule_id = g.id AND s.status = 'booked';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.move_group_date(uuid, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.move_group_date(uuid, timestamptz) TO authenticated;

-- Cancels one date for the whole group. Members' paid shares go to Refunds to approve.
CREATE OR REPLACE FUNCTION public.cancel_group_date(_schedule_id uuid, _reason text DEFAULT '')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  g public.offering_schedule%ROWTYPE;
  o public.mentorship_offerings%ROWTYPE;
  n integer;
BEGIN
  SELECT * INTO g FROM public.offering_schedule WHERE id = _schedule_id FOR UPDATE;
  IF g.id IS NULL THEN
    RAISE EXCEPTION 'Date not found' USING ERRCODE = 'P0002';
  END IF;
  o := public.my_group_offering(g.offering_id);
  IF g.status <> 'scheduled' OR g.starts_at <= now() THEN
    RAISE EXCEPTION 'Only upcoming dates can be cancelled' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.offering_schedule SET status = 'cancelled', email_pending = 'cancelled', updated_at = now() WHERE id = g.id;
  -- notify_session_event tells each member; refund_on_session_cancel and the earnings trigger do the money.
  UPDATE public.sessions
     SET status = 'cancelled', cancelled_by = uid, cancelled_at = now(),
         cancellation_reason = coalesce(nullif(btrim(_reason), ''), 'The mentor cancelled this group date')
   WHERE schedule_id = g.id AND status = 'booked';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.cancel_group_date(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.cancel_group_date(uuid, text) TO authenticated;

-- Cancels every upcoming date (the group ends early).
CREATE OR REPLACE FUNCTION public.cancel_group_rest(_offering_id uuid, _reason text DEFAULT '')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE := public.my_group_offering(_offering_id);
  g record;
  n integer := 0;
BEGIN
  FOR g IN SELECT id FROM public.offering_schedule WHERE offering_id = o.id AND status = 'scheduled' AND starts_at > now() ORDER BY starts_at LOOP
    PERFORM public.cancel_group_date(g.id, _reason);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.cancel_group_rest(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.cancel_group_rest(uuid, text) TO authenticated;

-- Removes a mentee from the group: their upcoming sessions are cancelled (paid shares go on the refund list)
-- and their invitation is withdrawn so they can't join again.
CREATE OR REPLACE FUNCTION public.remove_group_member(_offering_id uuid, _mentee_id uuid, _reason text DEFAULT '')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  o public.mentorship_offerings%ROWTYPE := public.my_group_offering(_offering_id);
  n integer;
BEGIN
  UPDATE public.sessions
     SET status = 'cancelled', cancelled_by = uid, cancelled_at = now(),
         cancellation_reason = coalesce(nullif(btrim(_reason), ''), 'The mentor removed you from this group')
   WHERE offering_id = o.id AND mentee_id = _mentee_id AND schedule_id IS NOT NULL
     AND status = 'booked' AND scheduled_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.offering_invites SET status = 'revoked' WHERE offering_id = o.id AND mentee_id = _mentee_id;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.remove_group_member(uuid, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.remove_group_member(uuid, uuid, text) TO authenticated;

-- --- Courses refuse groups; invitations say which it is --------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_course_slots(_offering_id uuid, _slots timestamptz[])
RETURNS timestamptz[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o record;
  sorted timestamptz[];
  i integer;
BEGIN
  SELECT off.id, off.session_count, off.duration_minutes, off.schedule_mode, coalesce(mp.buffer_time_minutes, 0) AS buffer
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  WHERE off.id = _offering_id;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'This course isn''t available to book' USING ERRCODE = 'P0001';
  END IF;
  IF o.schedule_mode = 'fixed' THEN
    RAISE EXCEPTION 'This group has fixed dates: join it from your invitation' USING ERRCODE = 'P0001';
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
$$;
REVOKE EXECUTE ON FUNCTION public.check_course_slots(uuid, timestamptz[]) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prepare_paid_session(_user_id uuid, _offering_id uuid, _scheduled_at timestamptz)
RETURNS TABLE (mentor_id uuid, title text, duration_minutes integer, price numeric, mentor_payout numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  SELECT off.id, off.mentor_id, off.title, off.price, off.duration_minutes, off.is_free, off.visibility, off.session_count, off.schedule_mode
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  JOIN public.users u ON u.id = off.mentor_id
  WHERE off.id = _offering_id AND off.status = 'active' AND mp.is_active AND NOT u.is_disabled;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'This session isn''t available to book' USING ERRCODE = 'P0001';
  END IF;
  IF o.schedule_mode = 'fixed' THEN
    RAISE EXCEPTION 'This group has fixed dates: join it from your invitation' USING ERRCODE = 'P0001';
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
$$;
REVOKE EXECUTE ON FUNCTION public.prepare_paid_session(uuid, uuid, timestamptz) FROM public, anon, authenticated;

DROP FUNCTION IF EXISTS public.my_offering_invites();
CREATE FUNCTION public.my_offering_invites()
RETURNS TABLE (
  invite_id uuid, status text, invited_at timestamptz,
  offering_id uuid, title text, description text, duration_minutes integer, price numeric, is_free boolean, plus_eligible boolean,
  mentor_id uuid, mentor_name text, mentor_avatar_url text, mentor_slug text, mentor_role text, session_count integer,
  schedule_mode text, upcoming_dates integer, next_date timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT i.id, i.status, i.invited_at,
         o.id, o.title, o.description, o.duration_minutes, o.price, coalesce(o.is_free, false), coalesce(o.plus_eligible, false),
         o.mentor_id, u.full_name, u.avatar_url, mp.slug, mp."current_role", o.session_count,
         o.schedule_mode, g.upcoming::integer, g.next_date
  FROM public.offering_invites i
  JOIN public.mentorship_offerings o ON o.id = i.offering_id
  JOIN public.users u ON u.id = o.mentor_id
  JOIN public.mentor_profiles mp ON mp.user_id = o.mentor_id
  LEFT JOIN LATERAL (
    SELECT count(*) AS upcoming, min(x.starts_at) AS next_date
    FROM public.offering_schedule x
    WHERE x.offering_id = o.id AND x.status = 'scheduled' AND x.starts_at > now()
  ) g ON true
  WHERE i.mentee_id = auth.uid()
    AND i.status <> 'revoked'
    AND o.status = 'active'
    AND o.visibility = 'invite_only'
    AND mp.is_active AND NOT coalesce(u.is_disabled, false)
  ORDER BY (i.status = 'booked'), i.invited_at DESC;
$$;
REVOKE EXECUTE ON FUNCTION public.my_offering_invites() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_offering_invites() TO authenticated;
