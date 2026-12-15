-- Mentor offering tools (after the recurring sessions work, 20261210–20261212). Undo: supabase/rollbacks/.
--
--   mask_email(email)                  shows more of the email (riti****05@gmail.com instead of ri****@gmail.com),
--                                      so mentors can tell apart mentees with the same name
--   search_mentees_for_mentor(query)   the invite search without an offering, for the Add offering window (the
--                                      offering doesn't exist until it's saved)
--   preview_group_dates(minutes, dates) checks group dates (clashes, in the past) before the offering exists
--   mentorship_offerings.cover_image_url  an optional cover for a course, shown on the mentor's Featured programs
--                                      (list_public_offerings returns it); images in the public offering-covers
--                                      bucket, each mentor writes only their own folder
--   notify_session_event()             a course or group booking makes one notification for the mentee and one for
--                                      the mentor (on its first session), not one per session

-- --- Email hint ----------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mask_email(_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN _email IS NULL OR position('@' IN _email) < 2 THEN NULL
    ELSE (
      WITH p AS (SELECT split_part(_email, '@', 1) AS local, split_part(_email, '@', 2) AS domain)
      SELECT CASE
        WHEN length(local) >= 8 THEN left(local, 4) || '****' || right(local, 2)
        WHEN length(local) >= 5 THEN left(local, 2) || '***' || right(local, 1)
        ELSE left(local, 1) || '***'
      END || '@' || domain
      FROM p
    )
  END;
$$;
REVOKE EXECUTE ON FUNCTION public.mask_email(text) FROM public, anon, authenticated;

-- --- Invite search before the offering exists -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_mentees_for_mentor(_query text)
RETURNS TABLE (
  id uuid, full_name text, avatar_url text, email_hint text, college text, location text, headline text,
  joined_at timestamptz, invite_status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  q text := btrim(coalesce(_query, ''));
BEGIN
  IF uid IS NULL OR NOT (public.has_role(uid, 'mentor'::public.app_role) OR public.has_role(uid, 'admin'::public.app_role)) THEN
    RAISE EXCEPTION 'Only mentors can invite mentees' USING ERRCODE = '42501';
  END IF;
  IF length(q) < 2 THEN
    RETURN;
  END IF;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  RETURN QUERY
  SELECT u.id, u.full_name, u.avatar_url, public.mask_email(u.email),
         nullif(btrim(mp.organization_unit), ''), nullif(btrim(mp.location), ''), nullif(btrim(mp.headline), ''),
         u.created_at, NULL::text
  FROM public.users u
  JOIN public.user_roles r ON r.user_id = u.id AND r.role = 'mentee'::public.app_role
  LEFT JOIN public.mentee_profiles mp ON mp.user_id = u.id
  WHERE NOT coalesce(u.is_disabled, false)
    AND u.id <> uid
    AND (u.full_name ILIKE '%' || q || '%' OR u.email ILIKE q || '%')
  ORDER BY (u.full_name ILIKE q || '%') DESC, u.full_name
  LIMIT 20;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.search_mentees_for_mentor(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.search_mentees_for_mentor(text) TO authenticated;

-- --- Group dates before the offering exists ---------------------------------------------------------------------
-- The same check as preview_group_schedule, for the signed-in mentor's own calendar.
CREATE OR REPLACE FUNCTION public.preview_group_dates(_duration_minutes integer, _dates timestamptz[])
RETURNS TABLE (starts_at timestamptz, clash text, in_past boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid, 'mentor'::public.app_role) THEN
    RAISE EXCEPTION 'Only mentors can plan group dates' USING ERRCODE = '42501';
  END IF;
  IF _duration_minutes IS NULL OR _duration_minutes < 5 OR _duration_minutes > 480 THEN
    RAISE EXCEPTION 'Pick a session length first' USING ERRCODE = 'P0001';
  END IF;
  RETURN QUERY
  SELECT d, public.mentor_busy_reason(uid, d, _duration_minutes, NULL), d <= now()
  FROM (SELECT DISTINCT unnest(_dates) AS d) x
  WHERE d IS NOT NULL
  ORDER BY d
  LIMIT 10;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.preview_group_dates(integer, timestamptz[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.preview_group_dates(integer, timestamptz[]) TO authenticated;

-- --- Course covers ------------------------------------------------------------------------------------------------
ALTER TABLE public.mentorship_offerings ADD COLUMN IF NOT EXISTS cover_image_url text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mentorship_offerings_cover_image_url_check') THEN
    ALTER TABLE public.mentorship_offerings ADD CONSTRAINT mentorship_offerings_cover_image_url_check
      CHECK (cover_image_url IS NULL OR (cover_image_url ~ '^https?://' AND length(cover_image_url) <= 1000));
  END IF;
END $$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('offering-covers', 'offering-covers', true, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Offering covers public read" ON storage.objects;
CREATE POLICY "Offering covers public read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'offering-covers');

-- A mentor writes only <their user id>/...; admins anywhere in the bucket.
DROP POLICY IF EXISTS "Mentors upload own offering covers" ON storage.objects;
CREATE POLICY "Mentors upload own offering covers"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'offering-covers' AND (
      (public.has_role(auth.uid(), 'mentor'::public.app_role) AND (storage.foldername(name))[1] = auth.uid()::text) OR
      public.has_role(auth.uid(), 'admin'::public.app_role)
    )
  );

DROP POLICY IF EXISTS "Mentors update own offering covers" ON storage.objects;
CREATE POLICY "Mentors update own offering covers"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'offering-covers' AND (
      (public.has_role(auth.uid(), 'mentor'::public.app_role) AND (storage.foldername(name))[1] = auth.uid()::text) OR
      public.has_role(auth.uid(), 'admin'::public.app_role)
    )
  );

DROP POLICY IF EXISTS "Mentors delete own offering covers" ON storage.objects;
CREATE POLICY "Mentors delete own offering covers"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'offering-covers' AND (
      (public.has_role(auth.uid(), 'mentor'::public.app_role) AND (storage.foldername(name))[1] = auth.uid()::text) OR
      public.has_role(auth.uid(), 'admin'::public.app_role)
    )
  );

-- The public list gains the cover (its return type changes, so it's dropped and made again).
DROP FUNCTION IF EXISTS public.list_public_offerings();
CREATE FUNCTION public.list_public_offerings()
RETURNS TABLE (
  id uuid, title text, description text, duration_minutes integer, price numeric, category text, status text,
  mentor_id uuid, mentor_full_name text, mentor_avatar_url text, mentor_current_role text, plus_eligible boolean,
  session_count integer, cover_image_url text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.title, o.description, o.duration_minutes, o.price, o.category, o.status, o.mentor_id,
         u.full_name, u.avatar_url, mp."current_role", coalesce(o.plus_eligible, false), o.session_count,
         o.cover_image_url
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

-- --- One notification per course or group booking ----------------------------------------------------------------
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
  v_kind         TEXT;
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

    -- A course or a group: its sessions are booked together, so only the first one tells both sides, once.
    IF NEW.series_id IS NOT NULL AND COALESCE(NEW.series_total, 1) > 1 THEN
      IF COALESCE(NEW.series_index, 1) <> 1 THEN
        RETURN NEW;
      END IF;
      v_kind := CASE WHEN NEW.schedule_id IS NOT NULL THEN 'group' ELSE 'course' END;

      INSERT INTO notifications (user_id, title, message, type)
      VALUES (
        NEW.mentor_id,
        CASE WHEN v_kind = 'group' THEN 'New Group Member' ELSE 'New Course Booked' END,
        v_mentee_name || ' booked "' || v_title || '" (' || NEW.series_total || ' sessions), starting ' || v_time_str,
        'session_booked'
      );

      INSERT INTO notifications (user_id, title, message, type)
      VALUES (
        NEW.mentee_id,
        CASE WHEN v_kind = 'group' THEN 'Group Joined' ELSE 'Course Confirmed' END,
        'Your ' || NEW.series_total || '-session ' || v_kind || ' "' || v_title || '" with ' || v_mentor_name
          || ' is confirmed, starting ' || v_time_str || '. Every date is in My sessions.',
        'session_booked'
      );
      RETURN NEW;
    END IF;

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
