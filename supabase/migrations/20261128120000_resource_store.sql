-- Mentorle Books: a small store for mentor resources (books now; guides, templates and other resources later), with
-- orders paid through the existing Cashfree pipeline (payments.kind = 'order').
--
-- Commercials are data, edited by admins (Admin → Books):
--   * per format (e-book / paperback): MRP, discount % for everyone, discount % for members (any active plan),
--     GST % (added on top; 0 = none), shipping fee (paperback; 0 = free shipping);
--   * per resource: the mentor's share, a fixed % of the MRP (MOU), plus the MOU reference.
-- Every order keeps a snapshot of what was charged and the mentor's share, so later edits don't change old orders.
-- E-book files live in the private bucket `resource-files` at <format_id>/<file name>; buyers of that format can
-- download them (storage policy below), nobody else. Covers live in the public bucket `resource-covers`.
-- Later: mentors submit their own resources (resources.status 'pending' + review), shown on their profiles.

-- ---------- catalogue ----------
CREATE TABLE IF NOT EXISTS public.resource_categories (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 40),
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 60),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  kind text NOT NULL DEFAULT 'book' CHECK (kind IN ('book')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 200),
  blurb text CHECK (blurb IS NULL OR length(blurb) <= 200),
  description text CHECK (description IS NULL OR length(description) <= 5000),
  category_slug text REFERENCES public.resource_categories(slug) ON UPDATE CASCADE ON DELETE SET NULL,
  cover_path text,
  mentor_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  author_name text CHECK (author_name IS NULL OR length(author_name) <= 120),
  mentor_share_percent numeric(5, 2) NOT NULL DEFAULT 0 CHECK (mentor_share_percent BETWEEN 0 AND 100),
  mou_reference text CHECK (mou_reference IS NULL OR length(mou_reference) <= 200),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  featured boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  external_ref text,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_resources_status ON public.resources (status, sort_order);
CREATE INDEX IF NOT EXISTS idx_resources_mentor ON public.resources (mentor_id) WHERE mentor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.resource_formats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES public.resources(id) ON DELETE CASCADE,
  format text NOT NULL CHECK (format IN ('ebook', 'paperback')),
  mrp numeric(10, 2) NOT NULL CHECK (mrp > 0),
  discount_percent numeric(5, 2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  member_discount_percent numeric(5, 2) NOT NULL DEFAULT 0 CHECK (member_discount_percent BETWEEN 0 AND 100),
  gst_percent numeric(5, 2) NOT NULL DEFAULT 0 CHECK (gst_percent BETWEEN 0 AND 100),
  shipping_fee numeric(10, 2) NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
  file_name text CHECK (file_name IS NULL OR (file_name !~ '[/\\]' AND length(file_name) <= 200)),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (resource_id, format)
);

-- One row: where new-order alerts go.
CREATE TABLE IF NOT EXISTS public.store_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  ops_emails text[] NOT NULL DEFAULT ARRAY['support@mentorle.in'],
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.store_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

-- ---------- orders ----------
CREATE SEQUENCE IF NOT EXISTS public.order_number_seq START 1001;

CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE DEFAULT ('ML-' || nextval('public.order_number_seq')::text),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'failed', 'paid', 'processing', 'dispatched', 'delivered', 'cancelled', 'refunded')),
  fulfilment text NOT NULL CHECK (fulfilment IN ('digital', 'shipping')),
  subtotal numeric(10, 2) NOT NULL,           -- MRP x quantity
  discount_amount numeric(10, 2) NOT NULL DEFAULT 0,
  discount_label text,                        -- 'member' | 'standard' | null
  gst_amount numeric(10, 2) NOT NULL DEFAULT 0,
  shipping_fee numeric(10, 2) NOT NULL DEFAULT 0,
  total numeric(10, 2) NOT NULL,
  payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  contact_name text NOT NULL,
  contact_email text NOT NULL,
  contact_phone text,
  ship_name text,
  ship_phone text,
  ship_line1 text,
  ship_line2 text,
  ship_city text,
  ship_state text,
  ship_pincode text,
  courier text,
  tracking_number text,
  tracking_url text CHECK (tracking_url IS NULL OR tracking_url ~ '^https?://'),
  paid_at timestamptz,
  dispatched_at timestamptz,
  delivered_at timestamptz,
  admin_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON public.orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  resource_id uuid REFERENCES public.resources(id) ON DELETE SET NULL,
  format_id uuid REFERENCES public.resource_formats(id) ON DELETE SET NULL,
  title text NOT NULL,
  format text NOT NULL,
  cover_path text,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 10),
  mrp numeric(10, 2) NOT NULL,
  discount_percent numeric(5, 2) NOT NULL DEFAULT 0,
  unit_price numeric(10, 2) NOT NULL,
  gst_percent numeric(5, 2) NOT NULL DEFAULT 0,
  gst_amount numeric(10, 2) NOT NULL DEFAULT 0,
  mentor_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  mentor_share_percent numeric(5, 2) NOT NULL DEFAULT 0,
  mentor_share_amount numeric(10, 2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON public.order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_mentor ON public.order_items (mentor_id) WHERE mentor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_items_format ON public.order_items (format_id);

-- The order's timeline (admins see everything; the student sees the customer-facing events).
CREATE TABLE IF NOT EXISTS public.order_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  type text NOT NULL,
  detail text,
  visible_to_customer boolean NOT NULL DEFAULT false,
  actor uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON public.order_events (order_id, created_at);

-- Book orders are paid like sessions and events.
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_kind_check CHECK (kind = ANY (ARRAY['session', 'event', 'addon', 'subscription', 'membership', 'order']));

-- ---------- updated_at ----------
CREATE OR REPLACE FUNCTION public.store_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS trg_resources_touch ON public.resources;
CREATE TRIGGER trg_resources_touch BEFORE UPDATE ON public.resources FOR EACH ROW EXECUTE FUNCTION public.store_touch_updated_at();
DROP TRIGGER IF EXISTS trg_resource_formats_touch ON public.resource_formats;
CREATE TRIGGER trg_resource_formats_touch BEFORE UPDATE ON public.resource_formats FOR EACH ROW EXECUTE FUNCTION public.store_touch_updated_at();
DROP TRIGGER IF EXISTS trg_orders_touch ON public.orders;
CREATE TRIGGER trg_orders_touch BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.store_touch_updated_at();

-- ---------- access ----------
ALTER TABLE public.resource_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resource_formats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "categories readable" ON public.resource_categories;
CREATE POLICY "categories readable" ON public.resource_categories FOR SELECT USING (true);
DROP POLICY IF EXISTS "categories admin" ON public.resource_categories;
CREATE POLICY "categories admin" ON public.resource_categories FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- Separate policies so anonymous visitors only ever evaluate the published check (they can't run has_role).
DROP POLICY IF EXISTS "resources published readable" ON public.resources;
CREATE POLICY "resources published readable" ON public.resources FOR SELECT USING (status = 'published');
DROP POLICY IF EXISTS "resources own mentor" ON public.resources;
CREATE POLICY "resources own mentor" ON public.resources FOR SELECT TO authenticated USING (mentor_id = auth.uid());
DROP POLICY IF EXISTS "resources admin" ON public.resources;
CREATE POLICY "resources admin" ON public.resources FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "formats readable" ON public.resource_formats;
CREATE POLICY "formats readable" ON public.resource_formats FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.resources r WHERE r.id = resource_id AND r.status = 'published'));
DROP POLICY IF EXISTS "formats own mentor" ON public.resource_formats;
CREATE POLICY "formats own mentor" ON public.resource_formats FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.resources r WHERE r.id = resource_id AND r.mentor_id = auth.uid()));
DROP POLICY IF EXISTS "formats admin" ON public.resource_formats;
CREATE POLICY "formats admin" ON public.resource_formats FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "store settings admin" ON public.store_settings;
CREATE POLICY "store settings admin" ON public.store_settings FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- Orders are created and changed only by the functions below; students read their own, admins read everything.
DROP POLICY IF EXISTS "orders own or admin" ON public.orders;
CREATE POLICY "orders own or admin" ON public.orders FOR SELECT TO authenticated USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "order items own or admin" ON public.order_items;
CREATE POLICY "order items own or admin" ON public.order_items FOR SELECT TO authenticated USING (
  public.has_role(auth.uid(), 'admin') OR EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid()));
DROP POLICY IF EXISTS "order events own or admin" ON public.order_events;
CREATE POLICY "order events own or admin" ON public.order_events FOR SELECT TO authenticated USING (
  public.has_role(auth.uid(), 'admin') OR (visible_to_customer AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid())));

GRANT SELECT ON public.resource_categories, public.resources, public.resource_formats TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.resource_categories, public.resources, public.resource_formats TO authenticated;
GRANT SELECT, UPDATE ON public.store_settings TO authenticated;
GRANT SELECT ON public.orders, public.order_items, public.order_events TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.orders, public.order_items, public.order_events FROM anon, authenticated;

-- ---------- storage ----------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('resource-covers', 'resource-covers', true, 5242880, ARRAY['image/webp', 'image/png', 'image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('resource-files', 'resource-files', false, 104857600, ARRAY['application/pdf', 'application/epub+zip'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "resource covers read" ON storage.objects;
CREATE POLICY "resource covers read" ON storage.objects FOR SELECT USING (bucket_id = 'resource-covers');
DROP POLICY IF EXISTS "resource covers admin write" ON storage.objects;
CREATE POLICY "resource covers admin write" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'resource-covers' AND public.has_role(auth.uid(), 'admin'))
  WITH CHECK (bucket_id = 'resource-covers' AND public.has_role(auth.uid(), 'admin'));

-- E-books: admins manage them; a student can read <format_id>/<file> once they have a paid order for that format.
DROP POLICY IF EXISTS "resource files admin" ON storage.objects;
CREATE POLICY "resource files admin" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'resource-files' AND public.has_role(auth.uid(), 'admin'))
  WITH CHECK (bucket_id = 'resource-files' AND public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "resource files buyers" ON storage.objects;
CREATE POLICY "resource files buyers" ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'resource-files' AND EXISTS (
    SELECT 1 FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
     WHERE o.user_id = auth.uid() AND o.status IN ('paid', 'processing', 'dispatched', 'delivered')
       AND oi.format = 'ebook' AND oi.format_id::text = (storage.foldername(name))[1]));

-- ---------- pricing ----------
-- The one place a price is worked out: MRP, the better of the everyone / member discount (no stacking), rounded to
-- whole rupees, GST on top of the discounted price, then shipping.
CREATE OR REPLACE FUNCTION public.price_resource_format(_format_id uuid, _user_id uuid)
RETURNS TABLE (mrp numeric, discount_percent numeric, discount_label text, unit_price numeric, gst_percent numeric, gst_amount numeric, shipping_fee numeric, total numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  f public.resource_formats;
  member boolean := false;
  d numeric;
BEGIN
  SELECT * INTO f FROM public.resource_formats WHERE id = _format_id;
  IF f.id IS NULL THEN
    RAISE EXCEPTION 'This format isn''t available' USING ERRCODE = 'P0002';
  END IF;
  IF _user_id IS NOT NULL THEN
    member := EXISTS (SELECT 1 FROM public.active_membership(_user_id));
  END IF;
  d := CASE WHEN member AND f.member_discount_percent > f.discount_percent THEN f.member_discount_percent ELSE f.discount_percent END;
  mrp := f.mrp;
  discount_percent := d;
  discount_label := CASE WHEN d = 0 THEN NULL WHEN member AND f.member_discount_percent > f.discount_percent THEN 'member' ELSE 'standard' END;
  unit_price := round(f.mrp * (1 - d / 100));
  gst_percent := f.gst_percent;
  gst_amount := round(unit_price * f.gst_percent / 100, 2);
  shipping_fee := CASE WHEN f.format = 'paperback' THEN f.shipping_fee ELSE 0 END;
  total := unit_price + gst_amount + shipping_fee;
  RETURN NEXT;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.price_resource_format(uuid, uuid) FROM public, anon, authenticated;

-- The signed-in student's price for a format (the site shows it before checkout).
CREATE OR REPLACE FUNCTION public.my_resource_price(_format_id uuid)
RETURNS TABLE (mrp numeric, discount_percent numeric, discount_label text, unit_price numeric, gst_percent numeric, gst_amount numeric, shipping_fee numeric, total numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.* FROM public.price_resource_format(_format_id, auth.uid()) p
   WHERE EXISTS (SELECT 1 FROM public.resource_formats f JOIN public.resources r ON r.id = f.resource_id
                  WHERE f.id = _format_id AND f.is_active AND r.status = 'published')
$$;
GRANT EXECUTE ON FUNCTION public.my_resource_price(uuid) TO anon, authenticated;

-- ---------- orders: create, pay, fail ----------
-- Called by cashfree-create-order (service role) for a signed-in mentee. One format, one copy.
CREATE OR REPLACE FUNCTION public.create_resource_order(_user_id uuid, _format_id uuid, _contact jsonb, _shipping jsonb DEFAULT NULL)
RETURNS TABLE (order_id uuid, order_number text, total numeric, title text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  f public.resource_formats;
  r public.resources;
  p record;
  o public.orders;
  name text := nullif(trim(coalesce(_contact ->> 'name', '')), '');
  email text := lower(nullif(trim(coalesce(_contact ->> 'email', '')), ''));
  phone text := regexp_replace(coalesce(_contact ->> 'phone', ''), '\D', '', 'g');
  pin text := regexp_replace(coalesce(_shipping ->> 'pincode', ''), '\D', '', 'g');
BEGIN
  SELECT * INTO f FROM public.resource_formats WHERE id = _format_id AND is_active;
  SELECT * INTO r FROM public.resources WHERE id = f.resource_id AND status = 'published';
  IF f.id IS NULL OR r.id IS NULL THEN
    RAISE EXCEPTION 'This book isn''t available right now' USING ERRCODE = 'P0002', HINT = 'unavailable';
  END IF;
  IF name IS NULL OR length(name) < 2 OR email IS NULL OR email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Enter your name and a valid email' USING ERRCODE = '22023', HINT = 'contact';
  END IF;
  IF f.format = 'ebook' AND EXISTS (
    SELECT 1 FROM public.order_items oi JOIN public.orders x ON x.id = oi.order_id
     WHERE x.user_id = _user_id AND oi.format_id = f.id AND x.status IN ('paid', 'processing', 'dispatched', 'delivered')) THEN
    RAISE EXCEPTION 'You already own this e-book. Find it in My orders.' USING ERRCODE = '23505', HINT = 'already_owned';
  END IF;
  IF f.format = 'paperback' AND (
       length(trim(coalesce(_shipping ->> 'name', ''))) < 2 OR length(regexp_replace(coalesce(_shipping ->> 'phone', ''), '\D', '', 'g')) < 10
    OR length(trim(coalesce(_shipping ->> 'line1', ''))) < 3 OR length(trim(coalesce(_shipping ->> 'city', ''))) < 2
    OR length(trim(coalesce(_shipping ->> 'state', ''))) < 2 OR pin !~ '^[1-9][0-9]{5}$') THEN
    RAISE EXCEPTION 'Enter a complete delivery address' USING ERRCODE = '22023', HINT = 'shipping';
  END IF;

  SELECT * INTO p FROM public.price_resource_format(f.id, _user_id);

  INSERT INTO public.orders (user_id, fulfilment, subtotal, discount_amount, discount_label, gst_amount, shipping_fee, total,
                             contact_name, contact_email, contact_phone, ship_name, ship_phone, ship_line1, ship_line2, ship_city, ship_state, ship_pincode)
  VALUES (_user_id, CASE WHEN f.format = 'paperback' THEN 'shipping' ELSE 'digital' END, p.mrp, p.mrp - p.unit_price, p.discount_label, p.gst_amount, p.shipping_fee, p.total,
          name, email, nullif(phone, ''),
          CASE WHEN f.format = 'paperback' THEN trim(_shipping ->> 'name') END,
          CASE WHEN f.format = 'paperback' THEN regexp_replace(_shipping ->> 'phone', '\D', '', 'g') END,
          CASE WHEN f.format = 'paperback' THEN trim(_shipping ->> 'line1') END,
          CASE WHEN f.format = 'paperback' THEN nullif(trim(coalesce(_shipping ->> 'line2', '')), '') END,
          CASE WHEN f.format = 'paperback' THEN trim(_shipping ->> 'city') END,
          CASE WHEN f.format = 'paperback' THEN trim(_shipping ->> 'state') END,
          CASE WHEN f.format = 'paperback' THEN pin END)
  RETURNING * INTO o;

  INSERT INTO public.order_items (order_id, resource_id, format_id, title, format, cover_path, mrp, discount_percent, unit_price, gst_percent, gst_amount,
                                  mentor_id, mentor_share_percent, mentor_share_amount)
  VALUES (o.id, r.id, f.id, r.title, f.format, r.cover_path, p.mrp, p.discount_percent, p.unit_price, p.gst_percent, p.gst_amount,
          r.mentor_id, r.mentor_share_percent, round(p.mrp * r.mentor_share_percent / 100, 2));

  INSERT INTO public.order_events (order_id, type, detail, visible_to_customer, actor) VALUES (o.id, 'created', 'Order placed', true, _user_id);

  order_id := o.id; order_number := o.order_number; total := o.total; title := r.title;
  RETURN NEXT;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.create_resource_order(uuid, uuid, jsonb, jsonb) FROM public, anon, authenticated;

-- Payment confirmed (verify call or webhook; safe to repeat). E-book orders are delivered at once (the file is in
-- My orders); paperback orders wait for dispatch.
CREATE OR REPLACE FUNCTION public.complete_resource_order(_payment_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.orders;
BEGIN
  SELECT x.* INTO o FROM public.orders x JOIN public.payments p ON p.id = _payment_id
   WHERE x.id = p.reference_id OR x.payment_id = p.id LIMIT 1;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'No order for this payment';
  END IF;
  IF o.status IN ('pending_payment', 'failed') THEN
    UPDATE public.orders
       SET status = CASE WHEN fulfilment = 'digital' THEN 'delivered' ELSE 'paid' END,
           paid_at = now(), payment_id = _payment_id,
           delivered_at = CASE WHEN fulfilment = 'digital' THEN now() END
     WHERE id = o.id;
    INSERT INTO public.order_events (order_id, type, detail, visible_to_customer)
    VALUES (o.id, 'paid', CASE WHEN o.fulfilment = 'digital' THEN 'Payment received. Your e-book is ready to download.' ELSE 'Payment received. We''ll dispatch your book soon.' END, true);
    -- The admins' bell (the email to the order inbox is sent by the payment code).
    PERFORM public.notify_admins(
      'New book order',
      o.order_number || ': ' || coalesce((SELECT string_agg(title || ' (' || CASE format WHEN 'ebook' THEN 'E-book' ELSE 'Paperback' END || ')', ', ') FROM public.order_items WHERE order_id = o.id), 'a book')
        || CASE WHEN o.fulfilment = 'shipping' THEN ' · to dispatch' ELSE '' END,
      'book_order');
  END IF;
  RETURN o.id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.complete_resource_order(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fail_resource_order(_payment_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.orders x SET status = 'failed'
    FROM public.payments p
   WHERE p.id = _payment_id AND (x.id = p.reference_id OR x.payment_id = p.id) AND x.status = 'pending_payment';
$$;
REVOKE EXECUTE ON FUNCTION public.fail_resource_order(uuid) FROM public, anon, authenticated;

-- ---------- admin: fulfilment ----------
-- Moves an order along (processing → dispatched with tracking → delivered, or cancelled / refunded) and records it on
-- the timeline. The platform then asks send-order-email to tell the student. Refunding marks the payment refunded
-- (the refund itself is made on Cashfree).
CREATE OR REPLACE FUNCTION public.admin_update_order(_order_id uuid, _status text DEFAULT NULL, _courier text DEFAULT NULL,
                                                     _tracking_number text DEFAULT NULL, _tracking_url text DEFAULT NULL, _note text DEFAULT NULL)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.orders;
  next_status text := nullif(trim(coalesce(_status, '')), '');
  url text := nullif(trim(coalesce(_tracking_url, '')), '');
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only admins can update orders' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002';
  END IF;
  IF next_status IS NOT NULL AND next_status NOT IN ('processing', 'dispatched', 'delivered', 'cancelled', 'refunded') THEN
    RAISE EXCEPTION 'Unknown status' USING ERRCODE = '22023';
  END IF;
  IF next_status IS NOT NULL AND o.status IN ('pending_payment', 'failed') AND next_status <> 'cancelled' THEN
    RAISE EXCEPTION 'This order hasn''t been paid' USING ERRCODE = '22023';
  END IF;
  IF url IS NOT NULL AND url !~ '^https?://' THEN
    RAISE EXCEPTION 'The tracking link must start with https://' USING ERRCODE = '22023';
  END IF;
  IF next_status = 'dispatched' AND o.fulfilment <> 'shipping' THEN
    RAISE EXCEPTION 'E-book orders aren''t dispatched' USING ERRCODE = '22023';
  END IF;
  IF next_status = 'dispatched' AND url IS NULL AND nullif(trim(coalesce(_tracking_number, o.tracking_number, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Add a tracking link or number to mark it dispatched' USING ERRCODE = '22023';
  END IF;

  UPDATE public.orders SET
    status = coalesce(next_status, status),
    courier = coalesce(nullif(trim(coalesce(_courier, '')), ''), courier),
    tracking_number = coalesce(nullif(trim(coalesce(_tracking_number, '')), ''), tracking_number),
    tracking_url = coalesce(url, tracking_url),
    dispatched_at = CASE WHEN next_status = 'dispatched' THEN coalesce(dispatched_at, now()) ELSE dispatched_at END,
    delivered_at = CASE WHEN next_status = 'delivered' THEN coalesce(delivered_at, now()) ELSE delivered_at END,
    admin_note = CASE WHEN _note IS NOT NULL AND next_status IS NULL THEN nullif(trim(_note), '') ELSE admin_note END
  WHERE id = o.id
  RETURNING * INTO o;

  IF next_status IS NOT NULL THEN
    INSERT INTO public.order_events (order_id, type, detail, visible_to_customer, actor)
    VALUES (o.id, next_status,
            CASE next_status
              WHEN 'processing' THEN 'We''re preparing your order.'
              WHEN 'dispatched' THEN 'Dispatched' || coalesce(' with ' || o.courier, '') || coalesce(' · tracking ' || o.tracking_number, '')
              WHEN 'delivered' THEN 'Delivered'
              WHEN 'cancelled' THEN 'Order cancelled' || coalesce(': ' || nullif(trim(coalesce(_note, '')), ''), '')
              WHEN 'refunded' THEN 'Refunded' || coalesce(': ' || nullif(trim(coalesce(_note, '')), ''), '')
            END,
            true, auth.uid());
  ELSIF url IS NOT NULL OR nullif(trim(coalesce(_tracking_number, '')), '') IS NOT NULL THEN
    INSERT INTO public.order_events (order_id, type, detail, visible_to_customer, actor)
    VALUES (o.id, 'tracking_updated', 'Tracking updated' || coalesce(' · ' || o.tracking_number, ''), true, auth.uid());
  ELSIF _note IS NOT NULL THEN
    INSERT INTO public.order_events (order_id, type, detail, visible_to_customer, actor) VALUES (o.id, 'note', nullif(trim(_note), ''), false, auth.uid());
  END IF;

  IF next_status = 'refunded' AND o.payment_id IS NOT NULL THEN
    UPDATE public.payments SET status = 'refunded', updated_at = now() WHERE id = o.payment_id AND status = 'paid';
  END IF;
  RETURN o;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.admin_update_order(uuid, text, text, text, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_order(uuid, text, text, text, text, text) TO authenticated;

-- ---------- mentor: their books' sales (no student details) ----------
CREATE OR REPLACE FUNCTION public.my_resource_sales()
RETURNS TABLE (order_number text, ordered_at timestamptz, resource_id uuid, title text, format text, mrp numeric,
               mentor_share_percent numeric, mentor_share_amount numeric, status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.order_number, coalesce(o.paid_at, o.created_at), oi.resource_id, oi.title, oi.format, oi.mrp,
         oi.mentor_share_percent, oi.mentor_share_amount, o.status
    FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
   WHERE oi.mentor_id = auth.uid() AND o.status IN ('paid', 'processing', 'dispatched', 'delivered', 'refunded')
   ORDER BY coalesce(o.paid_at, o.created_at) DESC
$$;
REVOKE EXECUTE ON FUNCTION public.my_resource_sales() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_resource_sales() TO authenticated;

-- Starting categories (admins can add more).
INSERT INTO public.resource_categories (slug, label, sort_order) VALUES ('interview-prep', 'Interview prep', 1), ('development', 'Development', 2)
ON CONFLICT (slug) DO NOTHING;
