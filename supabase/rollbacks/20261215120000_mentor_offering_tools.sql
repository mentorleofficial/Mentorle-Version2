-- Rollback for 20261215120000_mentor_offering_tools. Run the rollback for anything newer first.
-- Course covers already uploaded stay in the offering-covers bucket's files table until removed by hand; the column
-- and the bucket's policies go. The functions it changed are put back as they were.

DROP FUNCTION IF EXISTS public.preview_group_dates(integer, timestamptz[]);
DROP FUNCTION IF EXISTS public.search_mentees_for_mentor(text);

DROP POLICY IF EXISTS "Offering covers public read" ON storage.objects;
DROP POLICY IF EXISTS "Mentors upload own offering covers" ON storage.objects;
DROP POLICY IF EXISTS "Mentors update own offering covers" ON storage.objects;
DROP POLICY IF EXISTS "Mentors delete own offering covers" ON storage.objects;

DROP FUNCTION IF EXISTS public.list_public_offerings();
CREATE FUNCTION public.list_public_offerings()
RETURNS TABLE (
  id uuid, title text, description text, duration_minutes integer, price numeric, category text, status text, mentor_id uuid,
  mentor_full_name text, mentor_avatar_url text, mentor_current_role text, plus_eligible boolean, session_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.title, o.description, o.duration_minutes, o.price, o.category, o.status, o.mentor_id,
         u.full_name, u.avatar_url, mp."current_role", coalesce(o.plus_eligible, false), o.session_count
  FROM public.mentorship_offerings o
  JOIN public.users u ON u.id = o.mentor_id
  LEFT JOIN public.mentor_profiles mp ON mp.user_id = o.mentor_id
  WHERE o.status = 'active'
    AND o.visibility = 'public'
    AND COALESCE(u.is_disabled, false) = false
    AND COALESCE(mp.is_active, true) = true
  ORDER BY o.created_at DESC;
$$;
GRANT EXECUTE ON FUNCTION public.list_public_offerings() TO anon, authenticated;

ALTER TABLE public.mentorship_offerings DROP CONSTRAINT IF EXISTS mentorship_offerings_cover_image_url_check;
ALTER TABLE public.mentorship_offerings DROP COLUMN IF EXISTS cover_image_url;

CREATE OR REPLACE FUNCTION public.mask_email(_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN _email IS NULL OR position('@' IN _email) < 2 THEN NULL
    ELSE left(split_part(_email, '@', 1), CASE WHEN length(split_part(_email, '@', 1)) > 3 THEN 2 ELSE 1 END)
         || '****@' || split_part(_email, '@', 2)
  END;
$$;
REVOKE EXECUTE ON FUNCTION public.mask_email(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notify_session_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_mentor_name  TEXT;
  v_mentee_name  TEXT;
  v_title        TEXT;
  v_time_str     TEXT;
BEGIN
  SELECT full_name INTO v_mentor_name FROM users WHERE id = COALESCE(NEW.mentor_id, OLD.mentor_id);
  SELECT full_name INTO v_mentee_name FROM users WHERE id = COALESCE(NEW.mentee_id, OLD.mentee_id);
  v_title    := COALESCE(NULLIF(COALESCE(NEW.title, OLD.title), ''), 'Session');
  v_time_str := to_char(
    COALESCE(NEW.scheduled_at, OLD.scheduled_at) AT TIME ZONE 'Asia/Kolkata',
    'Mon DD, YYYY at HH12:MI AM'
  );

  -- ── INSERT: new session booked ──────────────────────────────
  IF TG_OP = 'INSERT' THEN

    -- Mentor: someone booked a session
    INSERT INTO notifications (user_id, title, message, type)
    VALUES (
      NEW.mentor_id,
      'New Session Booked',
      v_mentee_name || ' booked "' || v_title || '" on ' || v_time_str,
      'session_booked'
    );

    -- Mentee: booking confirmation
    INSERT INTO notifications (user_id, title, message, type)
    VALUES (
      NEW.mentee_id,
      'Session Confirmed',
      'Your session "' || v_title || '" with ' || v_mentor_name || ' is confirmed for ' || v_time_str,
      'session_booked'
    );

  -- ── UPDATE ──────────────────────────────────────────────────
  ELSIF TG_OP = 'UPDATE' THEN

    -- Status → cancelled
    IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN

      -- Rescheduled (mentee booked a replacement slot)
      IF NEW.cancellation_reason = 'Rescheduled' THEN
        INSERT INTO notifications (user_id, title, message, type)
        VALUES (
          NEW.mentor_id,
          'Session Rescheduled',
          v_mentee_name || ' rescheduled "' || v_title || '" that was set for ' || v_time_str || '. A new time has been booked.',
          'session_rescheduled'
        );

      -- Mentor cancelled → notify mentee
      ELSIF NEW.cancelled_by = NEW.mentor_id THEN
        INSERT INTO notifications (user_id, title, message, type)
        VALUES (
          NEW.mentee_id,
          'Session Cancelled by Mentor',
          v_mentor_name || ' cancelled your session "' || v_title || '" scheduled for ' || v_time_str
            || CASE
                 WHEN NEW.cancellation_reason IS NOT NULL AND NEW.cancellation_reason <> ''
                 THEN '. Reason: ' || NEW.cancellation_reason
                 ELSE ''
               END,
          'session_cancelled_by_mentor'
        );

      -- Mentee cancelled → notify mentor
      ELSIF NEW.cancelled_by = NEW.mentee_id THEN
        INSERT INTO notifications (user_id, title, message, type)
        VALUES (
          NEW.mentor_id,
          'Session Cancelled by Mentee',
          v_mentee_name || ' cancelled the session "' || v_title || '" scheduled for ' || v_time_str
            || CASE
                 WHEN NEW.cancellation_reason IS NOT NULL AND NEW.cancellation_reason <> ''
                 THEN '. Reason: ' || NEW.cancellation_reason
                 ELSE ''
               END,
          'session_cancelled_by_mentee'
        );
      END IF;

    -- Status → completed → notify mentee
    ELSIF NEW.status = 'completed' AND OLD.status <> 'completed' THEN
      INSERT INTO notifications (user_id, title, message, type)
      VALUES (
        NEW.mentee_id,
        'Session Completed',
        'Your session "' || v_title || '" with ' || v_mentor_name || ' has been marked as completed. Share your feedback!',
        'session_completed'
      );

    -- Still booked but meeting URL or notes updated → notify mentee
    ELSIF NEW.status = 'booked' AND OLD.status = 'booked' AND (
      (NEW.meeting_url IS DISTINCT FROM OLD.meeting_url AND NEW.meeting_url IS NOT NULL AND NEW.meeting_url <> '')
      OR (NEW.notes IS DISTINCT FROM OLD.notes)
    ) THEN
      INSERT INTO notifications (user_id, title, message, type)
      VALUES (
        NEW.mentee_id,
        'Session Details Updated',
        v_mentor_name || ' updated details for your session "' || v_title || '" on ' || v_time_str,
        'session_updated'
      );
    END IF;

  END IF;

  RETURN COALESCE(NEW, OLD);
END;

$function$;
