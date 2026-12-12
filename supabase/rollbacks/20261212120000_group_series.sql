-- Rollback for 20261212120000_group_series. Run the rollback for anything newer first.
-- Group members' sessions stay as ordinary sessions (schedule_id is dropped). The payments kind check fails while
-- group payments exist: change them first (or delete them if they were never paid). Then re-run the function
-- definitions from 20261211120000_courses_and_refunds (set_offering_price, refund_on_session_cancel,
-- sync_refund_earnings, guard_course_booking, check_course_slots, prepare_paid_session, my_offering_invites) and
-- prevent_session_overlap / mentor_open_slots from their earlier migrations.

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
-- Fails if group members share a start time; cancel those sessions first.
CREATE UNIQUE INDEX sessions_mentor_slot_unique ON public.sessions (mentor_id, scheduled_at) WHERE status = 'booked';

DROP TABLE IF EXISTS public.offering_schedule;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_kind_check
  CHECK (kind = ANY (ARRAY['session', 'event', 'addon', 'subscription', 'membership', 'order', 'course']));

ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_schedule_mode_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS schedule_mode;
