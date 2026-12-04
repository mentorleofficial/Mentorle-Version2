-- Rollback for 20261201120000_contact_messages.sql: removes contact messages. Destroys every stored message: export
-- them first (Admin → Messages has them all).
DROP FUNCTION IF EXISTS public.submit_contact_message(text, text, text, text, text, text);
DROP TABLE IF EXISTS public.contact_messages;
NOTIFY pgrst, 'reload schema';
