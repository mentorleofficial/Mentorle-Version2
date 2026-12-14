-- Rollback for 20261211120000_courses_and_refunds. Run the rollback for anything newer first.
-- Course sessions already booked stay as ordinary sessions (their series columns are dropped). The refund list is
-- deleted, so the rollback stops while any refund on it is still pending or processing: approve or decline those
-- in Admin -> Refunds first (finished ones go with the table; the payments keep their own record). The functions it
-- changed are put back as they were at the end.

DO $$
DECLARE n integer;
BEGIN
  IF to_regclass('public.refund_requests') IS NOT NULL THEN
    SELECT count(*) INTO n FROM public.refund_requests WHERE status IN ('pending', 'processing');
    IF n > 0 THEN
      RAISE EXCEPTION '% refund(s) are still open in Admin -> Refunds. Approve or decline them first, then run this rollback again.', n;
    END IF;
  END IF;
END $$;

DROP TRIGGER IF EXISTS refund_on_failed_booking ON public.payments;
DROP TRIGGER IF EXISTS refund_on_event_cancel ON public.events_programs;
DROP TRIGGER IF EXISTS refund_on_session_cancel ON public.sessions;
DROP TRIGGER IF EXISTS guard_course_booking ON public.sessions;
DROP FUNCTION IF EXISTS public.refund_on_failed_booking();
DROP FUNCTION IF EXISTS public.refund_on_event_cancel();
DROP FUNCTION IF EXISTS public.refund_on_session_cancel();
DROP FUNCTION IF EXISTS public.finish_refund_request(uuid, boolean, text, jsonb, boolean, text);
DROP FUNCTION IF EXISTS public.claim_refund_request(uuid, uuid);
DROP FUNCTION IF EXISTS public.decline_refund_request(uuid, text);
DROP FUNCTION IF EXISTS public.list_refund_requests(text);
DROP FUNCTION IF EXISTS public.request_refund(uuid, uuid, numeric, text);
DROP TABLE IF EXISTS public.refund_requests;
DROP FUNCTION IF EXISTS public.complete_paid_course(uuid);
DROP FUNCTION IF EXISTS public.prepare_paid_course(uuid, uuid, timestamptz[]);
DROP FUNCTION IF EXISTS public.book_course(uuid, timestamptz[], text);
DROP FUNCTION IF EXISTS public.check_course_slots(uuid, timestamptz[]);
DROP FUNCTION IF EXISTS public.guard_course_booking();

UPDATE public.mentorship_offerings SET session_count = 1 WHERE session_count > 1;
-- Course payments already taken are real money records, so they stay as they are: the check then covers new rows only.
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.payments WHERE kind NOT IN ('session', 'event', 'addon', 'subscription', 'membership', 'order')) THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_kind_check CHECK (kind IN ('session', 'event', 'addon', 'subscription', 'membership', 'order')) NOT VALID;
  ELSE
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_kind_check CHECK (kind IN ('session', 'event', 'addon', 'subscription', 'membership', 'order'));
  END IF;
END $$;
DROP INDEX IF EXISTS public.sessions_series_idx;
ALTER TABLE public.sessions DROP COLUMN IF EXISTS series_total, DROP COLUMN IF EXISTS series_index, DROP COLUMN IF EXISTS series_id;
ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_session_count_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS session_count;

-- Functions this migration changed, put back exactly as they were before it ran (definitions and permissions
-- taken from the database just before the migration). Last, so the columns and tables above are already gone.

DROP FUNCTION IF EXISTS public.list_public_offerings();
CREATE OR REPLACE FUNCTION public.list_public_offerings()
 RETURNS TABLE(id uuid, title text, description text, duration_minutes integer, price numeric, category text, status text, mentor_id uuid, mentor_full_name text, mentor_avatar_url text, mentor_current_role text, plus_eligible boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT o.id, o.title, o.description, o.duration_minutes, o.price, o.category, o.status, o.mentor_id,
         u.full_name, u.avatar_url, mp."current_role", coalesce(o.plus_eligible, false)
  FROM public.mentorship_offerings o
  JOIN public.users u ON u.id = o.mentor_id
  LEFT JOIN public.mentor_profiles mp ON mp.user_id = o.mentor_id
  WHERE o.status = 'active'
    AND o.visibility = 'public'
    AND COALESCE(u.is_disabled, false) = false
    AND COALESCE(mp.is_active, true) = true
  ORDER BY o.created_at DESC;
$function$;
REVOKE ALL ON FUNCTION public.list_public_offerings() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO anon;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO service_role;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO PUBLIC;

DROP FUNCTION IF EXISTS public.my_offering_invites();
CREATE OR REPLACE FUNCTION public.my_offering_invites()
 RETURNS TABLE(invite_id uuid, status text, invited_at timestamp with time zone, offering_id uuid, title text, description text, duration_minutes integer, price numeric, is_free boolean, plus_eligible boolean, mentor_id uuid, mentor_name text, mentor_avatar_url text, mentor_slug text, mentor_role text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT i.id, i.status, i.invited_at,
         o.id, o.title, o.description, o.duration_minutes, o.price, coalesce(o.is_free, false), coalesce(o.plus_eligible, false),
         o.mentor_id, u.full_name, u.avatar_url, mp.slug, mp."current_role"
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
  SELECT off.id, off.mentor_id, off.title, off.price, off.duration_minutes, off.is_free, off.visibility
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  JOIN public.users u ON u.id = off.mentor_id
  WHERE off.id = _offering_id AND off.status = 'active' AND mp.is_active AND NOT u.is_disabled;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'This session isn''t available to book' USING ERRCODE = 'P0001';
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
  IF NEW.is_free THEN
    NEW.price := 0;
    RETURN NEW;
  END IF;
  SELECT p.price INTO grid_price FROM public.tier_session_price(NEW.mentor_id, NEW.duration_minutes) p;
  IF grid_price IS NULL THEN
    RAISE EXCEPTION 'No session price is set for this mentor''s tier and length' USING ERRCODE = 'P0001';
  END IF;
  NEW.price := grid_price;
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
BEGIN
  IF NEW.status <> 'refunded' THEN
    RETURN NEW;
  END IF;
  IF NEW.kind = 'session' AND NEW.session_id IS NOT NULL THEN
    PERFORM public.reverse_earnings(ARRAY[NEW.session_id], ARRAY['paid_session']);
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
