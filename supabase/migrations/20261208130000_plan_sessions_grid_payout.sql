-- A plan's free session pays the mentor the same as a paid booking (client decision, 2026-12-08: Mentorle absorbs
-- plan benefits, as it does member discounts):
--   1:1 session  → the grid payout for the mentor's tier and the session's length (tier_session_price), the amount
--                  the Offerings page and Become a Mentor show. A length outside the grid falls back to the
--                  offering price minus the event commission, so the mentor is never paid nothing.
--   group event  → the ticket price minus the admin-set commission, as for a paid ticket (complete_paid_event).
-- This replaces payment_settings.plus_payout_percent (a % of the list price), which nothing reads any more; the
-- column stays so older code and reports keep working.
CREATE OR REPLACE FUNCTION public.consume_plus_session(_user_id uuid, _kind text, _mentor_id uuid, _reference_id uuid, _list_price numeric)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  m record;
  w record;
  used integer;
  commission numeric;
  list_price numeric := coalesce(_list_price, 0);
  accrued numeric;
  usage_id uuid;
BEGIN
  SELECT * INTO m FROM public.active_membership(_user_id);
  IF m.membership_id IS NULL THEN
    RAISE EXCEPTION 'NO_ACTIVE_MEMBERSHIP';
  END IF;
  PERFORM 1 FROM public.memberships WHERE id = m.membership_id FOR UPDATE;
  SELECT * INTO w FROM public.plus_quota_window(m.free_period, m.started_at, m.anchor_day, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  SELECT count(*) INTO used FROM public.plus_session_usage WHERE membership_id = m.membership_id AND quota_period_start = w.win_start;
  IF used >= m.free_sessions THEN
    RAISE EXCEPTION 'QUOTA_EXHAUSTED';
  END IF;

  IF _kind = 'session' THEN
    SELECT t.mentor_payout INTO accrued
      FROM public.sessions s
      CROSS JOIN LATERAL public.tier_session_price(_mentor_id, s.duration_minutes) t
     WHERE s.id = _reference_id;
  END IF;
  IF accrued IS NULL THEN
    SELECT commission_percent INTO commission FROM public.payment_settings LIMIT 1;
    accrued := list_price - round(list_price * coalesce(commission, 0)) / 100;
  END IF;
  accrued := greatest(round(accrued, 2), 0);

  INSERT INTO public.plus_session_usage (membership_id, user_id, kind, reference_id, mentor_id, list_price, accrued_amount, quota_period_start, quota_period_end)
  VALUES (m.membership_id, _user_id, _kind, _reference_id, _mentor_id, list_price, accrued, w.win_start, w.win_end)
  RETURNING id INTO usage_id;

  INSERT INTO public.mentor_earnings (mentor_id, source, reference_id, gross_amount, fee_amount, net_amount)
  VALUES (_mentor_id, CASE WHEN _kind = 'event' THEN 'plus_event' ELSE 'plus_session' END, _reference_id,
          list_price, greatest(list_price - accrued, 0), accrued);
  RETURN usage_id;
END;
$function$;
