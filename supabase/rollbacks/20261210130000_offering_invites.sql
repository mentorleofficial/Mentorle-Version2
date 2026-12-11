-- Rollback for 20261210130000_offering_invites.sql. Invite-only offerings become public again (the column goes).
-- prepare_paid_session keeps the invite check harmlessly until the column is dropped; recreate it from
-- 20261204120000_mentor_tier_pricing.sql afterwards.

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

DROP FUNCTION IF EXISTS public.list_public_offerings();
CREATE FUNCTION public.list_public_offerings()
RETURNS TABLE (
  id uuid, title text, description text, duration_minutes integer, price numeric, category text, status text, mentor_id uuid,
  mentor_full_name text, mentor_avatar_url text, mentor_current_role text, plus_eligible boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT o.id, o.title, o.description, o.duration_minutes, o.price, o.category, o.status, o.mentor_id,
         u.full_name, u.avatar_url, mp."current_role", coalesce(o.plus_eligible, false)
  FROM public.mentorship_offerings o
  JOIN public.users u ON u.id = o.mentor_id
  LEFT JOIN public.mentor_profiles mp ON mp.user_id = o.mentor_id
  WHERE o.status = 'active' AND COALESCE(u.is_disabled, false) = false AND COALESCE(mp.is_active, true) = true
  ORDER BY o.created_at DESC;
$$;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO anon, authenticated;

ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_visibility_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS visibility;
