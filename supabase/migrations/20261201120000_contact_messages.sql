-- Contact messages from mentorle.in's /contact form ("Send Us a Message"). Anyone can submit through
-- submit_contact_message(), which checks the fields, limits repeat submissions and tells admins (bell notification).
-- The site then asks the send-contact-email function to copy the message to support@mentorle.in (reply-to the
-- sender), once. Admins work through them on Admin → Messages (new → replied → closed, with an internal note).
-- Same shape and rules as speaker_requests (20261125120000).

CREATE TABLE IF NOT EXISTS public.contact_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  email         text NOT NULL CHECK (length(email) BETWEEN 5 AND 255),
  phone         text CHECK (phone IS NULL OR length(phone) <= 25),
  enquiry_type  text NOT NULL CHECK (enquiry_type IN ('students', 'mentors', 'universities', 'partnerships', 'general')),
  subject       text NOT NULL CHECK (length(subject) BETWEEN 2 AND 150),
  message       text NOT NULL CHECK (length(message) BETWEEN 10 AND 2000),
  user_id       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'replied', 'closed')),
  admin_note    text CHECK (admin_note IS NULL OR length(admin_note) <= 2000),
  emailed_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contact_messages_created ON public.contact_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contact_messages_email ON public.contact_messages (lower(email), created_at DESC);

ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_messages FROM anon, authenticated;
GRANT SELECT, UPDATE (status, admin_note, updated_at) ON public.contact_messages TO authenticated;
DROP POLICY IF EXISTS "Admins read contact messages" ON public.contact_messages;
CREATE POLICY "Admins read contact messages" ON public.contact_messages FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::app_role));
DROP POLICY IF EXISTS "Admins update contact messages" ON public.contact_messages;
CREATE POLICY "Admins update contact messages" ON public.contact_messages FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

-- The public way in. Returns the new message's id. At most 3 messages per email address an hour, and 30 an hour in
-- total, so the form can't be used to flood admins or the support inbox.
CREATE OR REPLACE FUNCTION public.submit_contact_message(
  _name text,
  _email text,
  _phone text,
  _enquiry_type text,
  _subject text,
  _message text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  addr text := lower(trim(coalesce(_email, '')));
  who text := trim(coalesce(_name, ''));
  topic text := trim(coalesce(_subject, ''));
  body text := trim(coalesce(_message, ''));
  label text;
  mid uuid;
BEGIN
  IF addr !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Enter a valid email address.' USING ERRCODE = '22023', HINT = 'invalid_email';
  END IF;
  label := CASE _enquiry_type
    WHEN 'students' THEN 'Students & Learners'
    WHEN 'mentors' THEN 'Mentors & Industry Professionals'
    WHEN 'universities' THEN 'Universities & Educational Institutions'
    WHEN 'partnerships' THEN 'Business & Strategic Partnerships'
    WHEN 'general' THEN 'General Enquiries'
  END;
  IF label IS NULL OR length(who) NOT BETWEEN 2 AND 100 OR length(topic) NOT BETWEEN 2 AND 150 OR length(body) NOT BETWEEN 10 AND 2000 THEN
    RAISE EXCEPTION 'Check the form and try again.' USING ERRCODE = '22023', HINT = 'invalid';
  END IF;
  IF (SELECT count(*) FROM public.contact_messages WHERE lower(email) = addr AND created_at > now() - interval '1 hour') >= 3
     OR (SELECT count(*) FROM public.contact_messages WHERE created_at > now() - interval '1 hour') >= 30 THEN
    RAISE EXCEPTION 'Too many messages. Please try again in a while.' USING ERRCODE = 'P0001', HINT = 'rate_limited';
  END IF;

  INSERT INTO public.contact_messages (name, email, phone, enquiry_type, subject, message, user_id)
  VALUES (who, addr, nullif(trim(coalesce(_phone, '')), ''), _enquiry_type, topic, body, auth.uid())
  RETURNING id INTO mid;

  PERFORM public.notify_admins('New contact message', who || ' · ' || label || ': "' || left(topic, 80) || '"', 'contact_message');
  RETURN mid;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.submit_contact_message(text, text, text, text, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.submit_contact_message(text, text, text, text, text, text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
