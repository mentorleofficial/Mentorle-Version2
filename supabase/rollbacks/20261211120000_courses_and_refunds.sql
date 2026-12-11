-- Rollback for 20261211120000_courses_and_refunds. Run the rollback for anything newer first.
-- Course sessions already booked stay as ordinary sessions (their series columns are dropped); refund requests are
-- deleted, so note any still pending first.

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

-- Then re-run from 20261210130000_offering_invites.sql: list_public_offerings, prepare_paid_session and
-- my_offering_invites; and from 20261204120000_mentor_tier_pricing.sql: set_offering_price; and from
-- 20261125130000_mentor_earnings_hold.sql: sync_refund_earnings. (They return fewer columns / skip courses.)
DROP FUNCTION IF EXISTS public.list_public_offerings();
DROP FUNCTION IF EXISTS public.my_offering_invites();

UPDATE public.mentorship_offerings SET session_count = 1 WHERE session_count > 1;
-- Fails while course payments exist: change their kind or delete them first.
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_kind_check CHECK (kind IN ('session', 'event', 'addon', 'subscription', 'membership', 'order'));
DROP INDEX IF EXISTS public.sessions_series_idx;
ALTER TABLE public.sessions DROP COLUMN IF EXISTS series_total, DROP COLUMN IF EXISTS series_index, DROP COLUMN IF EXISTS series_id;
ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_session_count_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS session_count;
