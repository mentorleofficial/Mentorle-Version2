-- Invite-only offerings.
--
-- An offering is Public (on the mentor's profile, bookable by anyone, as before) or Invite only: hidden from the
-- profile and the public lists, readable and bookable only by mentees the mentor invited. Mentors can invite any
-- mentee account; to tell people with the same name apart they see a partly hidden email (ra****@gmail.com), the
-- college, city, headline and when the account was made, never the full email.
--
--   mentorship_offerings.visibility   'public' | 'invite_only' (default public, so nothing changes for existing rows)
--   offering_invites                  one row per offering × mentee: invited → booked (first booking), or revoked
--   offering_invited(offering)        true when the signed-in user has a live invite (used by the read policy)
--   list_public_offerings()           public offerings only
--   search_mentees_for_invite()       the mentor's search (the offering's mentor or an admin)
--   invite_to_offering()              invites mentees: bell notification now, email by send-invite-email
--   revoke_offering_invite()          takes an invite back (before or after booking; sessions already booked stay)
--   list_offering_invites()           the offering's invites for its mentor / admins
--   my_offering_invites()             the signed-in mentee's invitations (mentorle.in /invites)
--   guard_invite_only_booking         sessions on an invite-only offering need a live invite (book_session,
--                                     book_plus_session); prepare_paid_session checks before payment
--   mark_invite_booked                the invite shows "booked" after the mentee's first session on it
--
-- Rollback: supabase/rollbacks/20261210130000_offering_invites.sql

ALTER TABLE public.mentorship_offerings
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public';
ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_visibility_check;
ALTER TABLE public.mentorship_offerings
  ADD CONSTRAINT mentorship_offerings_visibility_check CHECK (visibility IN ('public', 'invite_only'));

CREATE TABLE IF NOT EXISTS public.offering_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL REFERENCES public.mentorship_offerings(id) ON DELETE CASCADE,
  mentee_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  invited_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'booked', 'revoked')),
  invited_at timestamptz NOT NULL DEFAULT now(),
  booked_at timestamptz,
  revoked_at timestamptz,
  email_sent_at timestamptz,
  UNIQUE (offering_id, mentee_id)
);
CREATE INDEX IF NOT EXISTS offering_invites_mentee_idx ON public.offering_invites (mentee_id) WHERE status <> 'revoked';

ALTER TABLE public.offering_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.offering_invites FROM anon, authenticated;
GRANT SELECT ON public.offering_invites TO authenticated;
DROP POLICY IF EXISTS "Mentees read own invites" ON public.offering_invites;
CREATE POLICY "Mentees read own invites" ON public.offering_invites
  FOR SELECT TO authenticated USING (mentee_id = (SELECT auth.uid()));
-- Everything else goes through the functions below.

-- --- Who can read an offering ---------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.offering_invited(_offering_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.offering_invites i
    WHERE i.offering_id = _offering_id AND i.mentee_id = auth.uid() AND i.status <> 'revoked'
  );
$$;
REVOKE EXECUTE ON FUNCTION public.offering_invited(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.offering_invited(uuid) TO anon, authenticated;

-- Owners and admins still read everything through "Mentors manage own offerings".
ALTER POLICY "Anyone can read active offerings" ON public.mentorship_offerings
  USING (status = 'active'::text AND (visibility = 'public' OR public.offering_invited(id)));

DROP FUNCTION IF EXISTS public.list_public_offerings();
CREATE FUNCTION public.list_public_offerings()
RETURNS TABLE (
  id uuid, title text, description text, duration_minutes integer, price numeric, category text, status text, mentor_id uuid,
  mentor_full_name text, mentor_avatar_url text, mentor_current_role text, plus_eligible boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO anon, authenticated;

-- --- Shared pieces ------------------------------------------------------------------------------------------------

-- ra****@gmail.com: enough to tell two people with the same name apart, not enough to contact them.
CREATE OR REPLACE FUNCTION public.mask_email(_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN _email IS NULL OR position('@' IN _email) < 2 THEN NULL
    ELSE left(split_part(_email, '@', 1), CASE WHEN length(split_part(_email, '@', 1)) > 3 THEN 2 ELSE 1 END)
         || '****@' || split_part(_email, '@', 2)
  END;
$$;
REVOKE EXECUTE ON FUNCTION public.mask_email(text) FROM public, anon, authenticated;

-- The offering's mentor or an admin; raises otherwise. Returns the offering.
CREATE OR REPLACE FUNCTION public.assert_offering_manager(_offering_id uuid)
RETURNS public.mentorship_offerings
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.mentorship_offerings WHERE id = _offering_id;
  IF auth.uid() IS NULL OR o.id IS NULL
     OR NOT ((o.mentor_id = auth.uid() AND public.has_role(auth.uid(), 'mentor'::public.app_role))
             OR public.has_role(auth.uid(), 'admin'::public.app_role)) THEN
    RAISE EXCEPTION 'Offering not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN o;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.assert_offering_manager(uuid) FROM public, anon, authenticated;

-- --- The mentor's side --------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.search_mentees_for_invite(_offering_id uuid, _query text)
RETURNS TABLE (
  id uuid, full_name text, avatar_url text, email_hint text, college text, location text, headline text,
  joined_at timestamptz, invite_status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE;
  q text := btrim(coalesce(_query, ''));
BEGIN
  o := public.assert_offering_manager(_offering_id);
  IF length(q) < 2 THEN
    RETURN;
  END IF;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  RETURN QUERY
  SELECT u.id, u.full_name, u.avatar_url, public.mask_email(u.email),
         nullif(btrim(mp.organization_unit), ''), nullif(btrim(mp.location), ''), nullif(btrim(mp.headline), ''),
         u.created_at, i.status
  FROM public.users u
  JOIN public.user_roles r ON r.user_id = u.id AND r.role = 'mentee'::public.app_role
  LEFT JOIN public.mentee_profiles mp ON mp.user_id = u.id
  LEFT JOIN public.offering_invites i ON i.offering_id = o.id AND i.mentee_id = u.id
  WHERE NOT coalesce(u.is_disabled, false)
    AND u.id <> o.mentor_id
    AND (u.full_name ILIKE '%' || q || '%' OR u.email ILIKE q || '%')
  ORDER BY (u.full_name ILIKE q || '%') DESC, u.full_name
  LIMIT 20;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.search_mentees_for_invite(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.search_mentees_for_invite(uuid, text) TO authenticated;

-- Returns the invites that are new (or renewed after a revoke): those get the email.
CREATE OR REPLACE FUNCTION public.invite_to_offering(_offering_id uuid, _mentee_ids uuid[])
RETURNS TABLE (invite_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.mentorship_offerings%ROWTYPE;
  mentor_name text;
  mentee uuid;
  inv uuid;
BEGIN
  o := public.assert_offering_manager(_offering_id);
  IF o.visibility <> 'invite_only' THEN
    RAISE EXCEPTION 'Make the offering invite only before inviting mentees' USING ERRCODE = 'P0001';
  END IF;
  IF o.status <> 'active' THEN
    RAISE EXCEPTION 'Publish the offering before inviting mentees' USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(array_length(_mentee_ids, 1), 0) = 0 THEN
    RETURN;
  END IF;
  IF array_length(_mentee_ids, 1) > 50 THEN
    RAISE EXCEPTION 'Invite up to 50 mentees at a time' USING ERRCODE = 'P0001';
  END IF;
  SELECT full_name INTO mentor_name FROM public.users WHERE id = o.mentor_id;

  FOREACH mentee IN ARRAY (SELECT array_agg(DISTINCT m) FROM unnest(_mentee_ids) m) LOOP
    IF mentee = o.mentor_id
       OR NOT public.has_role(mentee, 'mentee'::public.app_role)
       OR EXISTS (SELECT 1 FROM public.users WHERE id = mentee AND coalesce(is_disabled, false)) THEN
      CONTINUE;
    END IF;
    inv := NULL;
    INSERT INTO public.offering_invites AS i (offering_id, mentee_id, invited_by)
    VALUES (o.id, mentee, auth.uid())
    ON CONFLICT (offering_id, mentee_id) DO UPDATE
      SET status = 'invited', invited_at = now(), invited_by = auth.uid(), revoked_at = NULL, booked_at = NULL, email_sent_at = NULL
      WHERE i.status = 'revoked'
    RETURNING i.id INTO inv;
    IF inv IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, title, message, type)
      VALUES (mentee, 'You''re invited',
              coalesce(mentor_name, 'A mentor') || ' invited you to book "' || coalesce(nullif(o.title, ''), 'a session') || '".',
              'offering_invite');
      invite_id := inv;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.invite_to_offering(uuid, uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.invite_to_offering(uuid, uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_offering_invite(_invite_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inv public.offering_invites%ROWTYPE;
BEGIN
  SELECT * INTO inv FROM public.offering_invites WHERE id = _invite_id;
  IF inv.id IS NULL THEN
    RAISE EXCEPTION 'Invite not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.assert_offering_manager(inv.offering_id);
  UPDATE public.offering_invites SET status = 'revoked', revoked_at = now() WHERE id = inv.id AND status <> 'revoked';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.revoke_offering_invite(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.revoke_offering_invite(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_offering_invites(_offering_id uuid)
RETURNS TABLE (
  id uuid, mentee_id uuid, full_name text, avatar_url text, email_hint text, college text, location text,
  status text, invited_at timestamptz, booked_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_offering_manager(_offering_id);
  RETURN QUERY
  SELECT i.id, i.mentee_id, u.full_name, u.avatar_url, public.mask_email(u.email),
         nullif(btrim(mp.organization_unit), ''), nullif(btrim(mp.location), ''),
         i.status, i.invited_at, i.booked_at
  FROM public.offering_invites i
  JOIN public.users u ON u.id = i.mentee_id
  LEFT JOIN public.mentee_profiles mp ON mp.user_id = i.mentee_id
  WHERE i.offering_id = _offering_id
  ORDER BY (i.status = 'revoked'), i.invited_at DESC;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.list_offering_invites(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_offering_invites(uuid) TO authenticated;

-- --- The mentee's side --------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.my_offering_invites()
RETURNS TABLE (
  invite_id uuid, status text, invited_at timestamptz,
  offering_id uuid, title text, description text, duration_minutes integer, price numeric, is_free boolean, plus_eligible boolean,
  mentor_id uuid, mentor_name text, mentor_avatar_url text, mentor_slug text, mentor_role text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;
REVOKE EXECUTE ON FUNCTION public.my_offering_invites() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_offering_invites() TO authenticated;

-- --- Booking ------------------------------------------------------------------------------------------------------

-- book_session and book_plus_session run as the signed-in mentee, so this trigger covers them. Paid sessions are
-- created by the payment code (no signed-in user) after prepare_paid_session checked the invite before payment.
CREATE OR REPLACE FUNCTION public.guard_invite_only_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.offering_id IS NULL OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.mentorship_offerings o WHERE o.id = NEW.offering_id AND o.visibility = 'invite_only')
     AND auth.uid() <> NEW.mentor_id
     AND NOT public.has_role(auth.uid(), 'admin'::public.app_role)
     AND NOT EXISTS (
       SELECT 1 FROM public.offering_invites i
       WHERE i.offering_id = NEW.offering_id AND i.mentee_id = NEW.mentee_id AND i.status <> 'revoked'
     ) THEN
    RAISE EXCEPTION 'This session is by invitation only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_invite_only_booking ON public.sessions;
CREATE TRIGGER guard_invite_only_booking
  BEFORE INSERT ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_invite_only_booking();

CREATE OR REPLACE FUNCTION public.mark_invite_booked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.offering_id IS NOT NULL THEN
    UPDATE public.offering_invites
       SET status = 'booked', booked_at = now()
     WHERE offering_id = NEW.offering_id AND mentee_id = NEW.mentee_id AND status = 'invited';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS mark_invite_booked ON public.sessions;
CREATE TRIGGER mark_invite_booked
  AFTER INSERT ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.mark_invite_booked();

-- Same as 20261204120000, plus the invite check before payment.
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
$$;
REVOKE EXECUTE ON FUNCTION public.prepare_paid_session(uuid, uuid, timestamptz) FROM public, anon, authenticated;
