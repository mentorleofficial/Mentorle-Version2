-- Mentor tiers and fixed 1:1 session pricing (Master Blueprint V12 §1, §2A, §4).
--
-- Mentors no longer set prices. An offering is what they offer (title, description, length, category) and whether
-- it's free; a paid offering's price comes from an admin-managed grid of tier × length:
--
--   mentor_tiers          the four tiers (Starter, Verified, Lead, Elite). Keys are fixed; admins can rename them.
--   tier_session_prices   one row per tier and length (15/30/45/60/90 min): the mentee price and the mentor payout.
--                         Admin → Settings → Payments → Session pricing. Admin-only (mentors see their own payouts
--                         through my_session_payouts(), never the mentee price minus a cut).
--   mentor_profiles.tier  set by admins only (Admin → Users → a mentor). New mentors start on Starter.
--
-- mentorship_offerings.price stays (checkout, book_session, the public RPCs and mentorle.in all read it) but the
-- database fills it in: free offerings are 0, paid ones get the grid price for the mentor's tier and the offering's
-- length. Whatever a client sends is ignored. Changing the grid or a mentor's tier reprices offerings at once.
--
-- Payout: the mentor payout is fixed when the mentee starts checkout (prepare_paid_session returns it, the order's
-- payload keeps it) and complete_paid_session records exactly that, so later grid edits never change an existing
-- booking's price or payout. Orders created before this migration fall back to the old commission maths.
--
-- Paid group events are unchanged: mentors set the per-mentee price and payment_settings.commission_percent applies.
-- Plan-funded free sessions (book_plus_session, plus_payout_percent) are unchanged too.
--
-- Rollback: supabase/rollbacks/20261204120000_mentor_tier_pricing.sql

-- --- Tiers and the price grid -------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.mentor_tiers (
  key text PRIMARY KEY CHECK (key IN ('starter', 'verified', 'lead', 'elite')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  description text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.mentor_tiers (key, name, description, sort_order) VALUES
  ('starter', 'Starter', 'Early-career professionals: foundational guidance, resume reviews and core skills.', 1),
  ('verified', 'Verified', 'Experienced professionals: mock interviews, project reviews and career guidance.', 2),
  ('lead', 'Lead', 'Senior engineers and leads: system design, architecture and leadership guidance.', 3),
  ('elite', 'Elite', 'Principal, staff, VP-level leaders and founders: strategic advisory.', 4)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.tier_session_prices (
  tier text NOT NULL REFERENCES public.mentor_tiers(key) ON DELETE CASCADE,
  duration_minutes integer NOT NULL CHECK (duration_minutes IN (15, 30, 45, 60, 90)),
  price numeric(10,2) NOT NULL CHECK (price > 0),
  mentor_payout numeric(10,2) NOT NULL CHECK (mentor_payout >= 0 AND mentor_payout <= price),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tier, duration_minutes)
);

-- The formula's inputs, for the admin grid's "fill from hourly payout" helper (§2A):
--   payout M = hourly payout × length ÷ 60
--   price  S = (M + gateway fee) ÷ (1 − platform share), gateway fee = pg_fee_percent of S
--            = M ÷ (1 − platform share − gateway fee), rounded up to the next ₹…99
ALTER TABLE public.payment_settings
  ADD COLUMN IF NOT EXISTS platform_share_percent numeric(5,2) NOT NULL DEFAULT 30 CHECK (platform_share_percent BETWEEN 0 AND 90),
  ADD COLUMN IF NOT EXISTS pg_fee_percent numeric(5,2) NOT NULL DEFAULT 2.36 CHECK (pg_fee_percent BETWEEN 0 AND 10);

-- Starting grid from the formula: hourly payouts of ₹500 (Starter), ₹800 (Verified), ₹1,200 (Lead) and ₹2,500
-- (Elite), 30% platform share, 2.36% gateway fee. Admins review and edit these before launch.
INSERT INTO public.tier_session_prices (tier, duration_minutes, price, mentor_payout)
SELECT r.tier, d.minutes,
       ceil(((round(r.hourly * d.minutes / 60.0) / (1 - 0.30 - 0.0236)) + 1) / 100.0) * 100 - 1,
       round(r.hourly * d.minutes / 60.0)
FROM (VALUES ('starter', 500), ('verified', 800), ('lead', 1200), ('elite', 2500)) AS r(tier, hourly)
CROSS JOIN (VALUES (15), (30), (45), (60), (90)) AS d(minutes)
ON CONFLICT (tier, duration_minutes) DO NOTHING;

ALTER TABLE public.mentor_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tier_session_prices ENABLE ROW LEVEL SECURITY;

-- Tier names are public (badges on mentor cards); only admins edit them.
DROP POLICY IF EXISTS "Anyone can read mentor tiers" ON public.mentor_tiers;
CREATE POLICY "Anyone can read mentor tiers" ON public.mentor_tiers FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "Admins update mentor tiers" ON public.mentor_tiers;
CREATE POLICY "Admins update mentor tiers" ON public.mentor_tiers FOR UPDATE TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

-- The grid (with payouts) is admin-only. Rows are never added or removed from the app: every tier × length always
-- has a price, so every paid offering can be priced.
DROP POLICY IF EXISTS "Admins read session prices" ON public.tier_session_prices;
CREATE POLICY "Admins read session prices" ON public.tier_session_prices FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));
DROP POLICY IF EXISTS "Admins update session prices" ON public.tier_session_prices;
CREATE POLICY "Admins update session prices" ON public.tier_session_prices FOR UPDATE TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

-- --- Mentor tier ---------------------------------------------------------------------------------------------------

ALTER TABLE public.mentor_profiles
  ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'starter' REFERENCES public.mentor_tiers(key);

-- Mentors edit their own profile row, so the tier is guarded here: only admins (or the service role, e.g. the
-- approval function) can set it. A mentor creating their own profile always starts on Starter.
CREATE OR REPLACE FUNCTION public.guard_mentor_tier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.tier := 'starter';
  ELSIF NEW.tier IS DISTINCT FROM OLD.tier THEN
    RAISE EXCEPTION 'Only admins can change a mentor''s tier' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_mentor_tier ON public.mentor_profiles;
CREATE TRIGGER guard_mentor_tier
  BEFORE INSERT OR UPDATE OF tier ON public.mentor_profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_mentor_tier();

-- --- Offerings: length from the fixed list, price from the grid ----------------------------------------------------

ALTER TABLE public.mentorship_offerings ADD COLUMN IF NOT EXISTS is_free boolean NOT NULL DEFAULT false;

-- The grid price for a mentor's tier and a length (no row for a length outside the grid). A mentor without a profile
-- row yet counts as Starter.
CREATE OR REPLACE FUNCTION public.tier_session_price(_mentor_id uuid, _duration_minutes integer)
RETURNS TABLE (price numeric, mentor_payout numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.price, t.mentor_payout
  FROM public.tier_session_prices t
  WHERE t.duration_minutes = _duration_minutes
    AND t.tier = coalesce((SELECT mp.tier FROM public.mentor_profiles mp WHERE mp.user_id = _mentor_id), 'starter');
$$;
REVOKE EXECUTE ON FUNCTION public.tier_session_price(uuid, integer) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_offering_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;

-- Existing offerings: free stays free, lengths snap to the nearest allowed one (ties go to the longer length).
-- Done before the trigger exists so the snap below is the only write; the reprice right after fills in prices.
UPDATE public.mentorship_offerings SET is_free = (coalesce(price, 0) <= 0);

-- Bulk writes below would otherwise send one mentorle.in refresh per offering; one is sent at the end instead.
SELECT set_config('mentorle.skip_site_notify', 'on', true);

UPDATE public.mentorship_offerings o
   SET duration_minutes = s.minutes
  FROM (
    SELECT off.id,
           (SELECT d FROM unnest(ARRAY[15, 30, 45, 60, 90]) d ORDER BY abs(d - off.duration_minutes), d DESC LIMIT 1) AS minutes
    FROM public.mentorship_offerings off
  ) s
 WHERE s.id = o.id AND o.duration_minutes IS DISTINCT FROM s.minutes;

DROP TRIGGER IF EXISTS set_offering_price ON public.mentorship_offerings;
CREATE TRIGGER set_offering_price
  BEFORE INSERT OR UPDATE ON public.mentorship_offerings
  FOR EACH ROW EXECUTE FUNCTION public.set_offering_price();

UPDATE public.mentorship_offerings SET price = price;

SELECT set_config('mentorle.skip_site_notify', 'off', true);

ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_duration_check;
ALTER TABLE public.mentorship_offerings
  ADD CONSTRAINT mentorship_offerings_duration_check CHECK (duration_minutes IN (15, 30, 45, 60, 90));

-- --- mentorle.in refresh: skippable for bulk reprices ----------------------------------------------------------------

-- Sends one refresh to mentorle.in (see 20261202120000_mentee_site_revalidate.sql).
CREATE OR REPLACE FUNCTION public.notify_mentee_site_now(_table text, _key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  base text;
  secret text;
BEGIN
  SELECT decrypted_secret INTO base FROM vault.decrypted_secrets WHERE name = 'mentee_site_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'mentee_site_revalidate_secret';
  IF coalesce(base, '') = '' OR coalesce(secret, '') = '' THEN
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := rtrim(base, '/') || '/api/revalidate',
    body := jsonb_build_object('table', _table, 'key', _key),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-revalidate-secret', secret),
    timeout_milliseconds := 5000
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_mentee_site_now: %', SQLERRM;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.notify_mentee_site_now(text, text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notify_mentee_site()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  key text;
BEGIN
  -- A bulk reprice sends a single refresh itself.
  IF current_setting('mentorle.skip_site_notify', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_NARGS > 0 THEN
    key := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END) ->> TG_ARGV[0];
  END IF;
  PERFORM public.notify_mentee_site_now(TG_TABLE_NAME, key);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_mentee_site: %', SQLERRM;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.notify_mentee_site() FROM public, anon, authenticated;

SELECT public.notify_mentee_site_now('mentorship_offerings', NULL);

-- --- Repricing when the grid or a tier changes ---------------------------------------------------------------------

-- Grid edited: every paid offering takes its new price (new bookings only; existing ones keep their order's price
-- and payout). One mentorle.in refresh for the lot.
CREATE OR REPLACE FUNCTION public.reprice_offerings_from_grid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM set_config('mentorle.skip_site_notify', 'on', true);
  UPDATE public.mentorship_offerings SET price = price WHERE NOT is_free;
  PERFORM set_config('mentorle.skip_site_notify', 'off', true);
  PERFORM public.notify_mentee_site_now('mentorship_offerings', NULL);
  PERFORM public.notify_mentee_site_now('tier_session_prices', NULL); -- the Become a Mentor page's payouts
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.reprice_offerings_from_grid() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS reprice_offerings ON public.tier_session_prices;
CREATE TRIGGER reprice_offerings
  AFTER UPDATE ON public.tier_session_prices
  FOR EACH STATEMENT EXECUTE FUNCTION public.reprice_offerings_from_grid();

-- A tier renamed: mentor cards, profiles and the Become a Mentor page show the name.
CREATE OR REPLACE FUNCTION public.notify_tier_renamed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.notify_mentee_site_now('mentor_tiers', NULL);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.notify_tier_renamed() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS notify_mentee_site ON public.mentor_tiers;
CREATE TRIGGER notify_mentee_site
  AFTER UPDATE ON public.mentor_tiers
  FOR EACH STATEMENT EXECUTE FUNCTION public.notify_tier_renamed();

-- A mentor moved to another tier: their paid offerings take that tier's prices.
CREATE OR REPLACE FUNCTION public.reprice_mentor_offerings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.mentorship_offerings SET price = price WHERE mentor_id = NEW.user_id AND NOT is_free;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.reprice_mentor_offerings() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS reprice_mentor_offerings ON public.mentor_profiles;
CREATE TRIGGER reprice_mentor_offerings
  AFTER UPDATE OF tier ON public.mentor_profiles
  FOR EACH ROW WHEN (OLD.tier IS DISTINCT FROM NEW.tier)
  EXECUTE FUNCTION public.reprice_mentor_offerings();

-- Admin save from Settings → Payments → Session pricing: tier names and the whole grid in one go, so offerings are
-- repriced (and mentorle.in refreshed) once. Only changed rows are written.
--   _prices: [{tier, duration_minutes, price, mentor_payout}]   _tiers: [{key, name}] (optional)
CREATE OR REPLACE FUNCTION public.save_session_pricing(_prices jsonb, _tiers jsonb DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Only admins can change session pricing' USING ERRCODE = '42501';
  END IF;
  IF _tiers IS NOT NULL THEN
    UPDATE public.mentor_tiers t
       SET name = btrim(x.name), updated_at = now()
      FROM jsonb_to_recordset(_tiers) AS x(key text, name text)
     WHERE t.key = x.key AND t.name IS DISTINCT FROM btrim(x.name);
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(coalesce(_prices, '[]'::jsonb)) AS x(tier text, duration_minutes integer, price numeric, mentor_payout numeric)
    JOIN public.tier_session_prices t ON t.tier = x.tier AND t.duration_minutes = x.duration_minutes
    WHERE t.price IS DISTINCT FROM x.price OR t.mentor_payout IS DISTINCT FROM x.mentor_payout
  ) THEN
    UPDATE public.tier_session_prices t
       SET price = x.price, mentor_payout = x.mentor_payout, updated_at = now()
      FROM jsonb_to_recordset(_prices) AS x(tier text, duration_minutes integer, price numeric, mentor_payout numeric)
     WHERE t.tier = x.tier AND t.duration_minutes = x.duration_minutes
       AND (t.price IS DISTINCT FROM x.price OR t.mentor_payout IS DISTINCT FROM x.mentor_payout);
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.save_session_pricing(jsonb, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.save_session_pricing(jsonb, jsonb) TO authenticated;

-- --- What mentors see: their tier and what they earn per length -----------------------------------------------------

CREATE OR REPLACE FUNCTION public.my_session_payouts()
RETURNS TABLE (tier text, tier_name text, duration_minutes integer, mentor_payout numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT mt.key, mt.name, t.duration_minutes, t.mentor_payout
  FROM public.mentor_profiles mp
  JOIN public.mentor_tiers mt ON mt.key = mp.tier
  JOIN public.tier_session_prices t ON t.tier = mp.tier
  WHERE mp.user_id = auth.uid()
  ORDER BY t.duration_minutes;
$$;
REVOKE EXECUTE ON FUNCTION public.my_session_payouts() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_session_payouts() TO authenticated;

-- Public: what each tier earns per length, for mentorle.in's Become a Mentor page (no mentee prices; those are on
-- the offerings themselves).
CREATE OR REPLACE FUNCTION public.list_tier_payouts()
RETURNS TABLE (tier text, tier_name text, duration_minutes integer, mentor_payout numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT mt.key, mt.name, t.duration_minutes, t.mentor_payout
  FROM public.tier_session_prices t
  JOIN public.mentor_tiers mt ON mt.key = t.tier
  ORDER BY mt.sort_order, t.duration_minutes;
$$;
REVOKE EXECUTE ON FUNCTION public.list_tier_payouts() FROM public;
GRANT EXECUTE ON FUNCTION public.list_tier_payouts() TO anon, authenticated;

-- --- Checkout: the payout is fixed when the order is created --------------------------------------------------------

DROP FUNCTION IF EXISTS public.prepare_paid_session(uuid, uuid, timestamptz);
CREATE FUNCTION public.prepare_paid_session(_user_id uuid, _offering_id uuid, _scheduled_at timestamptz)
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
$$;
REVOKE EXECUTE ON FUNCTION public.prepare_paid_session(uuid, uuid, timestamptz) FROM public, anon, authenticated;

-- Same as before, except the mentor's earning is the payout saved on the order (payload.mentor_payout).
CREATE OR REPLACE FUNCTION public.complete_paid_session(_payment_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p public.payments%ROWTYPE;
  b jsonb;
  o record;
  link text;
  sid uuid;
  commission numeric;
  gross numeric;
  payout numeric;
BEGIN
  SELECT * INTO p FROM public.payments WHERE id = _payment_id FOR UPDATE;
  IF p.id IS NULL OR p.kind <> 'session' OR p.status <> 'paid' THEN
    RAISE EXCEPTION 'Payment % is not a paid session', _payment_id;
  END IF;
  IF p.session_id IS NOT NULL OR coalesce((p.payload->>'needs_refund')::boolean, false) THEN
    RETURN p.session_id;
  END IF;
  b := p.payload->'booking';
  SELECT off.id, off.mentor_id, off.title, off.duration_minutes, mp.default_meeting_url
    INTO o
  FROM public.mentorship_offerings off
  JOIN public.mentor_profiles mp ON mp.user_id = off.mentor_id
  WHERE off.id = (b->>'offering_id')::uuid;

  DELETE FROM public.slot_holds WHERE payment_id = p.id;
  link := coalesce(nullif(btrim(o.default_meeting_url), ''), 'https://meet.jit.si/mentorle-' || gen_random_uuid());
  BEGIN
    -- The length booked is the one paid for (saved on the order), even if the offering changed since.
    INSERT INTO public.sessions (mentor_id, mentee_id, scheduled_at, duration_minutes, status, title, topic, mentee_notes, meeting_url, offering_id, program_id)
    VALUES (o.mentor_id, p.user_id, (b->>'scheduled_at')::timestamptz, coalesce((b->>'duration_minutes')::integer, o.duration_minutes), 'booked',
            coalesce(nullif(o.title, ''), 'Mentorship session'), '',
            left(btrim(coalesce(b->>'notes', '')), 2000), link, o.id, nullif(b->>'program_id', '')::uuid)
    RETURNING id INTO sid;
  EXCEPTION WHEN exclusion_violation OR unique_violation THEN
    -- The slot was taken while they paid (the hold expired): no session, flag the refund.
    UPDATE public.payments
       SET payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('needs_refund', true, 'refund_reason', 'The slot was taken before the payment completed'),
           updated_at = now()
     WHERE id = p.id;
    PERFORM public.notify_admins('Payment needs a refund',
      'A paid session couldn''t be booked because the slot was taken (order ' || coalesce(p.cashfree_order_id, p.id::text) || ', ₹' || p.amount || ').',
      'payment_refund_needed');
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (p.user_id, 'Booking couldn''t be completed',
            'That time was taken while you were paying, so the session wasn''t booked. Your payment of ₹' || p.amount || ' will be refunded.', 'payment_refund_needed');
    RETURN NULL;
  END;

  UPDATE public.payments SET session_id = sid, updated_at = now() WHERE id = p.id;
  gross := coalesce((p.payload->>'original_amount')::numeric, p.amount); -- the mentee price before any member discount
  payout := (p.payload->>'mentor_payout')::numeric;
  IF payout IS NULL THEN
    -- An order from before tier pricing: the old commission.
    SELECT commission_percent INTO commission FROM public.payment_settings LIMIT 1;
    payout := gross - round(gross * coalesce(commission, 0)) / 100;
  END IF;
  INSERT INTO public.mentor_earnings (mentor_id, source, reference_id, gross_amount, fee_amount, net_amount)
  VALUES (o.mentor_id, 'paid_session', sid, gross, gross - payout, payout);
  RETURN sid;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.complete_paid_session(uuid) FROM public, anon, authenticated;

-- --- Public RPCs: the tier for badges on mentorle.in ----------------------------------------------------------------

DROP FUNCTION IF EXISTS public.list_public_mentors();
CREATE FUNCTION public.list_public_mentors()
RETURNS TABLE (
  user_id uuid,
  slug text,
  full_name text,
  avatar_url text,
  headline text,
  bio text,
  expertise text[],
  years_experience integer,
  "current_role" text,
  current_organization text,
  domain text,
  tier text,
  tier_name text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, mp.slug, u.full_name, u.avatar_url,
         mp.headline, mp.bio, mp.expertise, mp.years_experience,
         mp.current_role, mp.current_organization, mp.domain,
         mp.tier, mt.name
  FROM public.mentor_profiles mp
  JOIN public.users u ON u.id = mp.user_id
  LEFT JOIN public.mentor_tiers mt ON mt.key = mp.tier
  WHERE mp.is_active = true
    AND u.is_disabled = false;
$$;
REVOKE EXECUTE ON FUNCTION public.list_public_mentors() FROM public;
GRANT EXECUTE ON FUNCTION public.list_public_mentors() TO anon, authenticated;

DROP FUNCTION IF EXISTS public.list_featured_mentors();
CREATE FUNCTION public.list_featured_mentors()
RETURNS TABLE (
  "position" smallint,
  user_id uuid,
  slug text,
  full_name text,
  avatar_url text,
  headline text,
  bio text,
  expertise text[],
  years_experience integer,
  "current_role" text,
  current_organization text,
  domain text,
  tier text,
  tier_name text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT f.position, u.id, mp.slug, u.full_name, u.avatar_url,
         mp.headline, mp.bio, mp.expertise, mp.years_experience,
         mp.current_role, mp.current_organization, mp.domain,
         mp.tier, mt.name
  FROM public.featured_mentors f
  JOIN public.mentor_profiles mp ON mp.user_id = f.mentor_id
  JOIN public.users u ON u.id = mp.user_id
  LEFT JOIN public.mentor_tiers mt ON mt.key = mp.tier
  WHERE mp.is_active = true
    AND u.is_disabled = false
    AND mp.slug IS NOT NULL
  ORDER BY f.position;
$$;
REVOKE EXECUTE ON FUNCTION public.list_featured_mentors() FROM public;
GRANT EXECUTE ON FUNCTION public.list_featured_mentors() TO anon, authenticated;

DROP FUNCTION IF EXISTS public.get_public_mentor(text);
CREATE FUNCTION public.get_public_mentor(_slug_or_id text)
RETURNS TABLE (
  user_id uuid,
  slug text,
  full_name text,
  avatar_url text,
  headline text,
  bio text,
  expertise text[],
  years_experience integer,
  current_organization text,
  "current_role" text,
  linkedin_url text,
  portfolio_url text,
  qualifications jsonb,
  experiences jsonb,
  is_active boolean,
  tier text,
  tier_name text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    u.id,
    mp.slug,
    u.full_name,
    u.avatar_url,
    mp.headline,
    mp.bio,
    mp.expertise,
    mp.years_experience,
    mp.current_organization,
    mp.current_role,
    mp.linkedin_url,
    mp.portfolio_url,
    mp.qualifications,
    mp.experiences,
    mp.is_active,
    mp.tier,
    mt.name
  FROM public.mentor_profiles mp
  JOIN public.users u ON u.id = mp.user_id
  LEFT JOIN public.mentor_tiers mt ON mt.key = mp.tier
  WHERE u.is_disabled = false
    AND (
      mp.is_active = true
      OR mp.user_id = auth.uid()
      OR public.has_role(auth.uid(), 'admin'::app_role)
    )
    AND (
      mp.slug = _slug_or_id
      OR mp.user_id::text = lower(_slug_or_id)
    )
  LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION public.get_public_mentor(text) FROM public;
GRANT EXECUTE ON FUNCTION public.get_public_mentor(text) TO anon, authenticated;
