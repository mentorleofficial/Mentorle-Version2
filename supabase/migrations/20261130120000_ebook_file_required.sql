-- E-books are only sold once their file is uploaded: the buyer downloads it straight after paying, so an e-book
-- format with no file gets no price and can't be ordered. (Admin → Books also refuses to publish one, and
-- mentorle.in hides it.) Replaces two functions from 20261128120000_resource_store; nothing else changes.

CREATE OR REPLACE FUNCTION public.my_resource_price(_format_id uuid)
RETURNS TABLE (mrp numeric, discount_percent numeric, discount_label text, unit_price numeric, gst_percent numeric, gst_amount numeric, shipping_fee numeric, total numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.* FROM public.price_resource_format(_format_id, auth.uid()) p
   WHERE EXISTS (SELECT 1 FROM public.resource_formats f JOIN public.resources r ON r.id = f.resource_id
                  WHERE f.id = _format_id AND f.is_active AND r.status = 'published'
                    AND (f.format <> 'ebook' OR f.file_name IS NOT NULL))
$$;
GRANT EXECUTE ON FUNCTION public.my_resource_price(uuid) TO anon, authenticated;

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
  -- An e-book can only be sold once its file is uploaded (the buyer downloads it straight after paying).
  SELECT * INTO f FROM public.resource_formats WHERE id = _format_id AND is_active AND (format <> 'ebook' OR file_name IS NOT NULL);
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
