-- Mentors set their own price for paid group events; Mentorle keeps the admin-set commission (payment_settings,
-- Admin → Settings → Payments) and the mentor earns the rest (complete_paid_event, and the same for a plan member's
-- free registration). payment_settings is admin-only, so this hands signed-in mentors and admins just the
-- commission the event form needs to show what they'll earn.
DROP FUNCTION IF EXISTS public.event_payout_terms();
CREATE FUNCTION public.event_payout_terms()
RETURNS TABLE (commission_percent numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.commission_percent
  FROM public.payment_settings s
  WHERE public.has_role(auth.uid(), 'mentor'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
  LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.event_payout_terms() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.event_payout_terms() TO authenticated;
