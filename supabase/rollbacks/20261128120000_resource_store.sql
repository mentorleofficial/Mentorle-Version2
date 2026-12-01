-- Rollback for 20261128120000_resource_store.sql: removes the books store (catalogue, orders, files). Destroys order
-- history: export it first. Book payments stay in public.payments.
DROP FUNCTION IF EXISTS public.my_resource_sales();
DROP FUNCTION IF EXISTS public.admin_update_order(uuid, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.fail_resource_order(uuid);
DROP FUNCTION IF EXISTS public.complete_resource_order(uuid);
DROP FUNCTION IF EXISTS public.create_resource_order(uuid, uuid, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.my_resource_price(uuid);
DROP FUNCTION IF EXISTS public.price_resource_format(uuid, uuid);
DROP POLICY IF EXISTS "resource covers read" ON storage.objects;
DROP POLICY IF EXISTS "resource covers admin write" ON storage.objects;
DROP POLICY IF EXISTS "resource files admin" ON storage.objects;
DROP POLICY IF EXISTS "resource files buyers" ON storage.objects;
-- Supabase blocks deleting storage files with SQL: the 'resource-covers' and 'resource-files' buckets stay. Empty and
-- delete them in Dashboard → Storage if they're no longer wanted.
DROP TABLE IF EXISTS public.order_events;
DROP TABLE IF EXISTS public.order_items;
DROP TABLE IF EXISTS public.orders;
DROP SEQUENCE IF EXISTS public.order_number_seq;
DROP TABLE IF EXISTS public.store_settings;
DROP TABLE IF EXISTS public.resource_formats;
DROP TABLE IF EXISTS public.resources;
DROP TABLE IF EXISTS public.resource_categories;
DROP FUNCTION IF EXISTS public.store_touch_updated_at();
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_kind_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_kind_check CHECK (kind = ANY (ARRAY['session', 'event', 'addon', 'subscription', 'membership'])) NOT VALID;
-- NOT VALID: past book payments (kind 'order') stay as records; only new rows are checked.
