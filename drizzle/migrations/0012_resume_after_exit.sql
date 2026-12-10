CREATE OR REPLACE FUNCTION public.resume_exam_after_exit(_hash text, _version integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.attempts;
  last_violation public.violations;
BEGIN
  SELECT * INTO a
  FROM public.attempts
  WHERE token_hash = _hash
  FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION 'Invalid session'; END IF;

  IF a.status = 'in_progress' AND a.resume_version = _version + 1 AND a.resume_allowed THEN
    RETURN;
  END IF;
  IF a.status <> 'suspended' OR a.resume_version <> _version THEN
    RAISE EXCEPTION 'Ujian tidak sedang ditangguhkan';
  END IF;
  IF a.deadline_at IS NULL OR a.deadline_at <= now() THEN
    RAISE EXCEPTION 'Waktu ujian telah berakhir';
  END IF;

  SELECT * INTO last_violation
  FROM public.violations
  WHERE attempt_id = a.id
  ORDER BY occurred_at DESC
  LIMIT 1;
  IF last_violation.id IS NULL OR last_violation.type NOT IN ('page_exit', 'tab_hidden') THEN
    RAISE EXCEPTION 'Pelanggaran ini memerlukan verifikasi guru';
  END IF;

  PERFORM set_config('app.allow_student_resume', 'true', true);
  UPDATE public.attempts
  SET status = 'in_progress', resume_allowed = true
  WHERE id = a.id;
END
$$;

REVOKE ALL ON FUNCTION public.resume_exam_after_exit(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resume_exam_after_exit(text, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
