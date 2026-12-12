-- Rollback for 20261210130000_offering_invites.sql. Invite-only offerings become public again (the column goes).
-- list_public_offerings and prepare_paid_session are put back as they were at the end.

DROP TRIGGER IF EXISTS guard_invite_only_booking ON public.sessions;
DROP TRIGGER IF EXISTS mark_invite_booked ON public.sessions;
DROP FUNCTION IF EXISTS public.guard_invite_only_booking();
DROP FUNCTION IF EXISTS public.mark_invite_booked();
DROP FUNCTION IF EXISTS public.my_offering_invites();
DROP FUNCTION IF EXISTS public.list_offering_invites(uuid);
DROP FUNCTION IF EXISTS public.revoke_offering_invite(uuid);
DROP FUNCTION IF EXISTS public.invite_to_offering(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.search_mentees_for_invite(uuid, text);
DROP FUNCTION IF EXISTS public.assert_offering_manager(uuid);
DROP FUNCTION IF EXISTS public.mask_email(text);

ALTER POLICY "Anyone can read active offerings" ON public.mentorship_offerings USING (status = 'active'::text);
DROP FUNCTION IF EXISTS public.offering_invited(uuid);
DROP TABLE IF EXISTS public.offering_invites;

ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_visibility_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS visibility;

-- Functions this migration changed, put back exactly as they were before it ran (definitions and permissions
-- taken from the database just before the migration). Last, so the columns and tables above are already gone.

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
    AND COALESCE(u.is_disabled, false) = false
    AND COALESCE(mp.is_active, true) = true
  ORDER BY o.created_at DESC;
$function$;
REVOKE ALL ON FUNCTION public.list_public_offerings() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO anon;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO service_role;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO PUBLIC;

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
  SELECT off.id, off.mentor_id, off.title, off.price, off.duration_minutes, off.is_free
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  JOIN public.users u ON u.id = off.mentor_id
  WHERE off.id = _offering_id AND off.status = 'active' AND mp.is_active AND NOT u.is_disabled;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'This session isn''t available to book' USING ERRCODE = 'P0001';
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
