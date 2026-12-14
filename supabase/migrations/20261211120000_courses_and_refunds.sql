-- Courses (multi-session offerings) and the admin "Refunds to approve" list. Decided 2026-12-10.
--
-- Courses
--   mentorship_offerings.session_count (1-10)   1 = an ordinary session; 2+ = a course: the mentee books every
--                                               session at once (each at a time they pick from the mentor's open
--                                               slots, all within 90 days) and pays once.
--   price                                       the tier grid price for the length × session_count (set_offering_price).
--                                               Courses can't be booked with a plan's free sessions (plus_eligible is
--                                               forced off); members still get their session discount.
--   sessions.series_id / series_index / series_total
--                                               the sessions of one course booking (Session 2 of 5). Ordinary
--                                               sessions leave them empty. Phase 4's group series will reuse them.
--   book_course()                               a free course, as the signed-in mentee.
--   prepare_paid_course() / complete_paid_course()
--                                               a paid course through checkout (payments.kind 'course'); the mentor
--                                               earns the grid payout for each session, saved on the order.
--   guard_course_booking                        a course's sessions can only be booked together (book_session,
--                                               book_plus_session and paid single-session checkout refuse them).
--
-- Refunds to approve
--   refund_requests                             one row per amount to give back: a cancelled paid session (its share
--                                               of a course), a paid registration for a cancelled event, or a payment
--                                               whose session couldn't be booked. Never automatic: an admin approves
--                                               each one (approve-refund refunds through Cashfree) or declines it.
--
-- Rollback: supabase/rollbacks/20261211120000_courses_and_refunds.sql

-- --- Offerings -------------------------------------------------------------------------------------------------

ALTER TABLE public.mentorship_offerings ADD COLUMN IF NOT EXISTS session_count integer NOT NULL DEFAULT 1;
ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_session_count_check;
ALTER TABLE public.mentorship_offerings
  ADD CONSTRAINT mentorship_offerings_session_count_check CHECK (session_count BETWEEN 1 AND 10);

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
$$;

DROP FUNCTION IF EXISTS public.list_public_offerings();
CREATE FUNCTION public.list_public_offerings()
RETURNS TABLE (
  id uuid, title text, description text, duration_minutes integer, price numeric, category text, status text, mentor_id uuid,
  mentor_full_name text, mentor_avatar_url text, mentor_current_role text, plus_eligible boolean, session_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.title, o.description, o.duration_minutes, o.price, o.category, o.status, o.mentor_id,
         u.full_name, u.avatar_url, mp."current_role", coalesce(o.plus_eligible, false), o.session_count
  FROM public.mentorship_offerings o
  JOIN public.users u ON u.id = o.mentor_id
  LEFT JOIN public.mentor_profiles mp ON mp.user_id = o.mentor_id
  WHERE o.status = 'active'
    AND o.visibility = 'public'
    AND COALESCE(u.is_disabled, false) = false
    AND COALESCE(mp.is_active, true) = true
  ORDER BY o.created_at DESC;
$$;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO anon, authenticated;

-- --- Sessions of a course --------------------------------------------------------------------------------------

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS series_id uuid,
  ADD COLUMN IF NOT EXISTS series_index smallint,
  ADD COLUMN IF NOT EXISTS series_total smallint;
CREATE INDEX IF NOT EXISTS sessions_series_idx ON public.sessions (series_id) WHERE series_id IS NOT NULL;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_kind_check CHECK (kind IN ('session', 'event', 'addon', 'subscription', 'membership', 'order', 'course'));

-- A course's sessions are booked together (book_course, complete_paid_course set the series); anything else
-- booking one of them alone is refused.
CREATE OR REPLACE FUNCTION public.guard_course_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.offering_id IS NULL OR NEW.series_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.mentorship_offerings o WHERE o.id = NEW.offering_id AND o.session_count > 1) THEN
    RAISE EXCEPTION 'This is a course: book all of its sessions together' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_course_booking() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS guard_course_booking ON public.sessions;
CREATE TRIGGER guard_course_booking BEFORE INSERT ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_course_booking();

-- Checks a course's chosen times: one per session, all different, each an open slot (within the 90-day booking
-- window), and far enough apart not to overlap (with the mentor's buffer). Raises a readable error otherwise.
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
$$;
REVOKE EXECUTE ON FUNCTION public.check_course_slots(uuid, timestamptz[]) FROM public, anon, authenticated;

-- A free course, booked by the signed-in mentee. Returns the sessions in order.
CREATE OR REPLACE FUNCTION public.book_course(_offering_id uuid, _slots timestamptz[], _notes text DEFAULT '')
RETURNS TABLE (session_id uuid, scheduled_at timestamptz, series_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  o record;
  sorted timestamptz[];
  link text;
  series uuid := gen_random_uuid();
  i integer;
  sid uuid;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Log in to book a course' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_role(uid, 'mentee'::public.app_role) THEN
    RAISE EXCEPTION 'Only mentee accounts can book sessions' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mentee_profiles WHERE user_id = uid AND onboarded_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Finish your profile before booking' USING ERRCODE = 'P0001';
  END IF;
  SELECT off.id, off.mentor_id, off.title, off.price, off.is_free, off.duration_minutes, off.session_count, mp.default_meeting_url
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  JOIN public.users u ON u.id = off.mentor_id
  WHERE off.id = _offering_id AND off.status = 'active' AND mp.is_active AND NOT u.is_disabled;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'This course isn''t available to book' USING ERRCODE = 'P0001';
  END IF;
  IF o.session_count < 2 THEN
    RAISE EXCEPTION 'This isn''t a course: book it as a single session' USING ERRCODE = 'P0001';
  END IF;
  IF o.mentor_id = uid THEN
    RAISE EXCEPTION 'You can''t book your own session' USING ERRCODE = 'P0001';
  END IF;
  IF NOT o.is_free AND coalesce(o.price, 0) > 0 THEN
    RAISE EXCEPTION 'This is a paid course: book it through checkout' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(o.mentor_id::text, 0));
  sorted := public.check_course_slots(o.id, _slots);
  link := coalesce(nullif(btrim(o.default_meeting_url), ''), 'https://meet.jit.si/mentorle-' || gen_random_uuid());

  FOR i IN 1 .. o.session_count LOOP
    -- guard_invite_only_booking checks the invite for invite-only courses.
    INSERT INTO public.sessions (mentor_id, mentee_id, scheduled_at, duration_minutes, status, title, topic, mentee_notes,
                                 meeting_url, offering_id, series_id, series_index, series_total)
    VALUES (o.mentor_id, uid, sorted[i], o.duration_minutes, 'booked', coalesce(nullif(o.title, ''), 'Course'), '',
            left(btrim(coalesce(_notes, '')), 2000), link, o.id, series, i, o.session_count)
    RETURNING id INTO sid;
    session_id := sid;
    scheduled_at := sorted[i];
    series_id := series;
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.book_course(uuid, timestamptz[], text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.book_course(uuid, timestamptz[], text) TO authenticated;

-- Checkout for a paid course (cashfree-create-order, as the system). Same checks as a single paid session, for
-- every chosen time. Returns the total price and the mentor's payout per session (both fixed on the order).
CREATE OR REPLACE FUNCTION public.prepare_paid_course(_user_id uuid, _offering_id uuid, _slots timestamptz[])
RETURNS TABLE (mentor_id uuid, title text, duration_minutes integer, session_count integer, price numeric, mentor_payout numeric, slots timestamptz[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o record;
  payout numeric;
  sorted timestamptz[];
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
    RAISE EXCEPTION 'This course isn''t available to book' USING ERRCODE = 'P0001';
  END IF;
  IF o.session_count < 2 THEN
    RAISE EXCEPTION 'This isn''t a course: book it as a single session' USING ERRCODE = 'P0001';
  END IF;
  IF o.visibility = 'invite_only' AND NOT EXISTS (
    SELECT 1 FROM public.offering_invites i WHERE i.offering_id = o.id AND i.mentee_id = _user_id AND i.status <> 'revoked'
  ) THEN
    RAISE EXCEPTION 'This course is by invitation only' USING ERRCODE = '42501';
  END IF;
  IF o.mentor_id = _user_id THEN
    RAISE EXCEPTION 'You can''t book your own session' USING ERRCODE = 'P0001';
  END IF;
  IF o.is_free OR coalesce(o.price, 0) <= 0 THEN
    RAISE EXCEPTION 'This course is free: book it without checkout' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.mentor_payout INTO payout FROM public.tier_session_price(o.mentor_id, o.duration_minutes) p;
  IF payout IS NULL THEN
    RAISE EXCEPTION 'This course isn''t available to book' USING ERRCODE = 'P0001';
  END IF;
  -- Checkouts the mentee abandoned for these times no longer block them.
  DELETE FROM public.slot_holds h WHERE h.mentee_id = _user_id AND h.mentor_id = o.mentor_id AND h.scheduled_at = ANY (_slots);
  sorted := public.check_course_slots(o.id, _slots);
  RETURN QUERY SELECT o.mentor_id, coalesce(nullif(o.title, ''), 'Course'), o.duration_minutes, o.session_count, o.price, payout, sorted;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.prepare_paid_course(uuid, uuid, timestamptz[]) FROM public, anon, authenticated;

-- Books a paid course's sessions once the payment is confirmed. Idempotent. If any time was taken while they
-- paid, none of the sessions is booked and the whole payment goes to Refunds to approve.
CREATE OR REPLACE FUNCTION public.complete_paid_course(_payment_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p public.payments%ROWTYPE;
  c jsonb;
  o record;
  link text;
  series uuid;
  n integer;
  i integer;
  sid uuid;
  first_id uuid;
  gross numeric;
  payout numeric;
BEGIN
  SELECT * INTO p FROM public.payments WHERE id = _payment_id FOR UPDATE;
  IF p.id IS NULL OR p.kind <> 'course' OR p.status <> 'paid' THEN
    RAISE EXCEPTION 'Payment % is not a paid course', _payment_id;
  END IF;
  IF p.session_id IS NOT NULL OR coalesce((p.payload->>'needs_refund')::boolean, false) THEN
    RETURN p.session_id;
  END IF;
  c := p.payload->'course';
  n := jsonb_array_length(c->'slots');
  SELECT off.id, off.mentor_id, off.title, mp.default_meeting_url
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  WHERE off.id = (c->>'offering_id')::uuid;

  DELETE FROM public.slot_holds WHERE payment_id = p.id;
  link := coalesce(nullif(btrim(o.default_meeting_url), ''), 'https://meet.jit.si/mentorle-' || gen_random_uuid());
  series := coalesce(nullif(c->>'series_id', '')::uuid, gen_random_uuid());
  BEGIN
    FOR i IN 1 .. n LOOP
      INSERT INTO public.sessions (mentor_id, mentee_id, scheduled_at, duration_minutes, status, title, topic, mentee_notes,
                                   meeting_url, offering_id, series_id, series_index, series_total)
      VALUES (o.mentor_id, p.user_id, (c->'slots'->>(i - 1))::timestamptz, (c->>'duration_minutes')::integer, 'booked',
              coalesce(nullif(o.title, ''), 'Course'), '', left(btrim(coalesce(c->>'notes', '')), 2000), link, o.id, series, i, n)
      RETURNING id INTO sid;
      IF i = 1 THEN
        first_id := sid;
      END IF;
    END LOOP;
  EXCEPTION WHEN exclusion_violation OR unique_violation THEN
    -- A time was taken while they paid (the hold expired): nothing is booked; the refund goes to the admins' list.
    UPDATE public.payments
       SET payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('needs_refund', true, 'refund_reason', 'A course time was taken before the payment completed'),
           updated_at = now()
     WHERE id = p.id;
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (p.user_id, 'Booking couldn''t be completed',
            'One of the times was taken while you were paying, so the course wasn''t booked. Your payment of ₹' || p.amount || ' will be refunded.',
            'payment_refund_needed');
    RETURN NULL;
  END;

  UPDATE public.payments
     SET session_id = first_id, payload = payload || jsonb_build_object('series_id', series), updated_at = now()
   WHERE id = p.id;
  gross := round(coalesce((p.payload->>'original_amount')::numeric, p.amount) / n, 2); -- per session, before any member discount
  payout := (p.payload->>'mentor_payout')::numeric;
  INSERT INTO public.mentor_earnings (mentor_id, source, reference_id, gross_amount, fee_amount, net_amount)
  SELECT o.mentor_id, 'paid_session', s.id, gross, gross - payout, payout
  FROM public.sessions s WHERE s.series_id = series;
  RETURN first_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.complete_paid_course(uuid) FROM public, anon, authenticated;

-- Refunding a whole course payment reverses every session's earnings (single sessions as before).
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
$$;

-- --- Refunds to approve ----------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.refund_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.sessions(id) ON DELETE SET NULL, -- the cancelled session (one of a course's)
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  amount numeric(10, 2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'refunded', 'declined')),
  admin_note text,
  decided_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  cashfree_refund_id text,
  gateway jsonb,
  manual boolean NOT NULL DEFAULT false, -- refunded outside Cashfree (an admin recorded it)
  created_at timestamptz NOT NULL DEFAULT now()
);
-- One request per payment and session (a whole-payment refund has no session).
CREATE UNIQUE INDEX IF NOT EXISTS refund_requests_once
  ON public.refund_requests (payment_id, coalesce(session_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS refund_requests_status_idx ON public.refund_requests (status, created_at DESC);

ALTER TABLE public.refund_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.refund_requests FROM anon, authenticated;
GRANT SELECT ON public.refund_requests TO authenticated;
DROP POLICY IF EXISTS "Admins read refund requests" ON public.refund_requests;
CREATE POLICY "Admins read refund requests" ON public.refund_requests
  FOR SELECT TO authenticated USING (public.has_role((SELECT auth.uid()), 'admin'::public.app_role));
DROP POLICY IF EXISTS "Mentees read own refund requests" ON public.refund_requests;
CREATE POLICY "Mentees read own refund requests" ON public.refund_requests
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- Adds a request (once) and tells the admins and the mentee.
CREATE OR REPLACE FUNCTION public.request_refund(_payment_id uuid, _session_id uuid, _amount numeric, _reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p public.payments%ROWTYPE;
  rid uuid;
BEGIN
  SELECT * INTO p FROM public.payments WHERE id = _payment_id;
  IF p.id IS NULL OR p.status <> 'paid' OR coalesce(_amount, 0) <= 0 THEN
    RETURN;
  END IF;
  INSERT INTO public.refund_requests (payment_id, session_id, user_id, amount, reason)
  VALUES (p.id, _session_id, p.user_id, round(least(_amount, p.amount), 2), _reason)
  ON CONFLICT DO NOTHING
  RETURNING id INTO rid;
  IF rid IS NULL THEN
    RETURN;
  END IF;
  PERFORM public.notify_admins('Refund to approve',
    '₹' || round(least(_amount, p.amount), 2) || ': ' || _reason || ' (order ' || coalesce(p.cashfree_order_id, p.id::text) || ').',
    'refund_requested');
END;
$$;
REVOKE EXECUTE ON FUNCTION public.request_refund(uuid, uuid, numeric, text) FROM public, anon, authenticated;

-- A paid session cancelled (by the mentor or an admin): its amount, or its share of a course, goes on the list.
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
$$;
REVOKE EXECUTE ON FUNCTION public.refund_on_session_cancel() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS refund_on_session_cancel ON public.sessions;
CREATE TRIGGER refund_on_session_cancel AFTER UPDATE OF status ON public.sessions
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION public.refund_on_session_cancel();

-- A paid event cancelled: every paid registration goes on the list.
CREATE OR REPLACE FUNCTION public.refund_on_event_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p record;
BEGIN
  IF NEW.status <> 'cancelled' THEN
    RETURN NEW;
  END IF;
  FOR p IN SELECT id, amount FROM public.payments WHERE kind = 'event' AND status = 'paid' AND reference_id = NEW.id LOOP
    PERFORM public.request_refund(p.id, NULL, p.amount, 'Cancelled event: ' || coalesce(nullif(NEW.title, ''), 'Event'));
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.refund_on_event_cancel() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS refund_on_event_cancel ON public.events_programs;
CREATE TRIGGER refund_on_event_cancel AFTER UPDATE OF status ON public.events_programs
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION public.refund_on_event_cancel();

-- A payment whose session or course couldn't be booked (payload.needs_refund): the whole amount goes on the list.
CREATE OR REPLACE FUNCTION public.refund_on_failed_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce((NEW.payload->>'needs_refund')::boolean, false) AND NOT coalesce((OLD.payload->>'needs_refund')::boolean, false) THEN
    PERFORM public.request_refund(NEW.id, NULL, NEW.amount, coalesce(NEW.payload->>'refund_reason', 'The booking couldn''t be completed'));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.refund_on_failed_booking() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS refund_on_failed_booking ON public.payments;
CREATE TRIGGER refund_on_failed_booking AFTER UPDATE OF payload ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.refund_on_failed_booking();

-- Payments already flagged before this list existed.
INSERT INTO public.refund_requests (payment_id, user_id, amount, reason)
SELECT p.id, p.user_id, p.amount, coalesce(p.payload->>'refund_reason', 'The booking couldn''t be completed')
FROM public.payments p
WHERE p.status = 'paid' AND coalesce((p.payload->>'needs_refund')::boolean, false)
ON CONFLICT DO NOTHING;

-- The admins' list.
CREATE OR REPLACE FUNCTION public.list_refund_requests(_status text DEFAULT 'pending')
RETURNS TABLE (
  id uuid, status text, amount numeric, reason text, created_at timestamptz, decided_at timestamptz, admin_note text, manual boolean,
  cashfree_refund_id text, payment_id uuid, payment_kind text, payment_amount numeric, cashfree_order_id text, paid_at timestamptz,
  mentee_id uuid, mentee_name text, mentee_email text, decided_by_name text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Admins only' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, r.status, r.amount, r.reason, r.created_at, r.decided_at, r.admin_note, r.manual, r.cashfree_refund_id,
         p.id, p.kind, p.amount, p.cashfree_order_id, p.created_at, u.id, u.full_name, u.email, d.full_name
  FROM public.refund_requests r
  JOIN public.payments p ON p.id = r.payment_id
  JOIN public.users u ON u.id = r.user_id
  LEFT JOIN public.users d ON d.id = r.decided_by
  WHERE _status = 'all' OR r.status = _status OR (_status = 'done' AND r.status IN ('refunded', 'declined'))
  ORDER BY r.created_at DESC
  LIMIT 500;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.list_refund_requests(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_refund_requests(text) TO authenticated;

-- Declining (no money back), by an admin, with a note the mentee sees.
CREATE OR REPLACE FUNCTION public.decline_refund_request(_id uuid, _note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.refund_requests%ROWTYPE;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Admins only' USING ERRCODE = '42501';
  END IF;
  IF length(btrim(coalesce(_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Add a short reason for the student' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.refund_requests
     SET status = 'declined', admin_note = left(btrim(_note), 500), decided_by = auth.uid(), decided_at = now()
   WHERE id = _id AND status = 'pending'
  RETURNING * INTO r;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'This refund has already been handled' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.notifications (user_id, title, message, type)
  VALUES (r.user_id, 'About your refund', 'We reviewed the refund of ₹' || r.amount || ' (' || r.reason || '): ' || r.admin_note, 'refund_declined');
END;
$$;
REVOKE EXECUTE ON FUNCTION public.decline_refund_request(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decline_refund_request(uuid, text) TO authenticated;

-- Approving goes through the approve-refund edge function (it calls Cashfree); it claims the request with this,
-- then records the result with finish_refund_request.
CREATE OR REPLACE FUNCTION public.claim_refund_request(_id uuid, _admin uuid)
RETURNS public.refund_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.refund_requests%ROWTYPE;
BEGIN
  UPDATE public.refund_requests SET status = 'processing', decided_by = _admin
   WHERE id = _id AND status = 'pending'
  RETURNING * INTO r;
  RETURN r;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.claim_refund_request(uuid, uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.finish_refund_request(_id uuid, _ok boolean, _refund_id text, _gateway jsonb, _manual boolean, _note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.refund_requests%ROWTYPE;
  refunded numeric;
BEGIN
  IF NOT _ok THEN
    UPDATE public.refund_requests SET status = 'pending', decided_by = NULL, gateway = _gateway WHERE id = _id AND status = 'processing';
    RETURN;
  END IF;
  UPDATE public.refund_requests
     SET status = 'refunded', decided_at = now(), cashfree_refund_id = _refund_id, gateway = _gateway, manual = coalesce(_manual, false),
         admin_note = nullif(left(btrim(coalesce(_note, '')), 500), '')
   WHERE id = _id AND status = 'processing'
  RETURNING * INTO r;
  IF r.id IS NULL THEN
    RETURN;
  END IF;
  -- The whole payment given back: mark it refunded (reverses whatever the mentor still has from it).
  SELECT coalesce(sum(x.amount), 0) INTO refunded FROM public.refund_requests x WHERE x.payment_id = r.payment_id AND x.status = 'refunded';
  UPDATE public.payments
     SET status = CASE WHEN refunded >= amount - 0.01 THEN 'refunded' ELSE status END,
         payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('refunded_amount', refunded),
         updated_at = now()
   WHERE id = r.payment_id;
  INSERT INTO public.notifications (user_id, title, message, type)
  VALUES (r.user_id, 'Refund approved',
          '₹' || r.amount || ' is on its way back to you (' || r.reason || '). It usually reaches your account in 5–7 working days.',
          'refund_approved');
END;
$$;
REVOKE EXECUTE ON FUNCTION public.finish_refund_request(uuid, boolean, text, jsonb, boolean, text) FROM public, anon, authenticated;

-- --- Single-session checkout refuses courses; invitations show a course's session count ----------------------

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
$$;
REVOKE EXECUTE ON FUNCTION public.prepare_paid_session(uuid, uuid, timestamptz) FROM public, anon, authenticated;

DROP FUNCTION IF EXISTS public.my_offering_invites();
CREATE FUNCTION public.my_offering_invites()
RETURNS TABLE (
  invite_id uuid, status text, invited_at timestamptz,
  offering_id uuid, title text, description text, duration_minutes integer, price numeric, is_free boolean, plus_eligible boolean,
  mentor_id uuid, mentor_name text, mentor_avatar_url text, mentor_slug text, mentor_role text, session_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;
REVOKE EXECUTE ON FUNCTION public.my_offering_invites() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_offering_invites() TO authenticated;
