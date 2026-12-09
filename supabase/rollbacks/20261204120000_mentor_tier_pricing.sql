-- Rollback for 20261204120000_mentor_tier_pricing.sql: mentors set offering prices again and paid sessions pay the
-- price minus payment_settings.commission_percent. Offerings keep the last grid price as their own price.
-- Re-apply 20261028120000 (prepare_paid_session, complete_paid_session), 20261023122000 (list_public_mentors),
-- 20261024120000 (list_featured_mentors), 20260820140000 (get_public_mentor) and 20261202120000 (notify_mentee_site)
-- after running this, to restore the previous function definitions.

DROP TRIGGER IF EXISTS set_offering_price ON public.mentorship_offerings;
DROP TRIGGER IF EXISTS reprice_offerings ON public.tier_session_prices;
DROP TRIGGER IF EXISTS notify_mentee_site ON public.mentor_tiers;
DROP TRIGGER IF EXISTS reprice_mentor_offerings ON public.mentor_profiles;
DROP TRIGGER IF EXISTS guard_mentor_tier ON public.mentor_profiles;

DROP FUNCTION IF EXISTS public.set_offering_price();
DROP FUNCTION IF EXISTS public.reprice_offerings_from_grid();
DROP FUNCTION IF EXISTS public.notify_tier_renamed();
DROP FUNCTION IF EXISTS public.reprice_mentor_offerings();
DROP FUNCTION IF EXISTS public.guard_mentor_tier();
DROP FUNCTION IF EXISTS public.my_session_payouts();
DROP FUNCTION IF EXISTS public.list_tier_payouts();
DROP FUNCTION IF EXISTS public.save_session_pricing(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.tier_session_price(uuid, integer);

ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_duration_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS is_free;
ALTER TABLE public.mentor_profiles DROP COLUMN IF EXISTS tier;
ALTER TABLE public.payment_settings DROP COLUMN IF EXISTS platform_share_percent, DROP COLUMN IF EXISTS pg_fee_percent;

DROP TABLE IF EXISTS public.tier_session_prices;
DROP TABLE IF EXISTS public.mentor_tiers;
