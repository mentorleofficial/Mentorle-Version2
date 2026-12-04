-- Rollback for 20261201130000_mentor_terms_acceptance.sql: stops requiring terms acceptance. The two columns are
-- kept (they hold the acceptance record of past applications); drop them separately only if that record isn't needed.
DROP TRIGGER IF EXISTS mentor_applications_require_terms ON public.mentor_applications;
DROP FUNCTION IF EXISTS public.require_mentor_terms();
NOTIFY pgrst, 'reload schema';
