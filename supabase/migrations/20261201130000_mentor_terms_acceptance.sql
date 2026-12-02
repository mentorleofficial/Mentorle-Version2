-- Mentor applications must accept the Mentor Terms & Conditions (mentorle.in/mentor-terms, effective 26 November
-- 2026), the Terms & Conditions and the Privacy Policy. The application form records when and which version; this
-- trigger makes it compulsory whenever an application is submitted or resubmitted (it becomes 'pending'), so it
-- can't be skipped by calling the API directly. Admin-created placeholder applications ('changes_requested') and
-- admin decisions on older applications aren't affected.

ALTER TABLE public.mentor_applications
  ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS terms_version text CHECK (terms_version IS NULL OR length(terms_version) <= 40);

CREATE OR REPLACE FUNCTION public.require_mentor_terms()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'pending' THEN
    IF TG_OP = 'INSERT' AND NEW.terms_accepted_at IS NULL THEN
      RAISE EXCEPTION 'Accept the Mentor Terms & Conditions to apply.' USING ERRCODE = '23514', HINT = 'terms_required';
    END IF;
    -- A resubmission needs a fresh acceptance, not the one from an earlier attempt.
    IF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM 'pending'
       AND (NEW.terms_accepted_at IS NULL OR NEW.terms_accepted_at IS NOT DISTINCT FROM OLD.terms_accepted_at) THEN
      RAISE EXCEPTION 'Accept the Mentor Terms & Conditions to resubmit.' USING ERRCODE = '23514', HINT = 'terms_required';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mentor_applications_require_terms ON public.mentor_applications;
CREATE TRIGGER mentor_applications_require_terms
  BEFORE INSERT OR UPDATE OF status, terms_accepted_at ON public.mentor_applications
  FOR EACH ROW EXECUTE FUNCTION public.require_mentor_terms();

NOTIFY pgrst, 'reload schema';
