-- Withdrawal requests are created only by request_withdrawal() (SECURITY DEFINER): it takes the mentor's whole
-- available balance and marks those earnings withdrawn against the request. The old insert policy also let a mentor
-- add a request row straight through the API with any amount and no earnings behind it, which an admin paying by
-- hand could then pay out. The app never inserts directly, so the policy goes.
DROP POLICY IF EXISTS "Mentors create own withdrawals" ON public.withdrawal_requests;
