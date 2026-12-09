CREATE OR REPLACE FUNCTION public.lock_exam_exit(_hash text, _type text, _version integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.attempts;
  last_violation public.violations;
BEGIN
  IF _type NOT IN ('tab_hidden', 'window_blur', 'exit_fullscreen', 'navigation', 'page_exit') THEN
    RAISE EXCEPTION 'Invalid event';
  END IF;

  SELECT * INTO a
  FROM public.attempts
  WHERE token_hash = _hash
  FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION 'Invalid session'; END IF;
  IF a.resume_version <> _version THEN RETURN; END IF;

  IF a.status = 'suspended' THEN
    IF _type = 'page_exit' THEN
      SELECT * INTO last_violation
      FROM public.violations
      WHERE attempt_id = a.id
      ORDER BY occurred_at DESC
      LIMIT 1;
      IF last_violation.id IS NULL OR last_violation.type <> 'page_exit' THEN
        INSERT INTO public.violations(attempt_id, exam_id, type)
        VALUES (a.id, a.exam_id, _type);
        UPDATE public.attempts
        SET violation_count = violation_count + 1, resume_allowed = false
        WHERE id = a.id;
      END IF;
    END IF;
    RETURN;
  END IF;

  IF a.status <> 'in_progress' THEN RETURN; END IF;
  INSERT INTO public.violations(attempt_id, exam_id, type)
  VALUES (a.id, a.exam_id, _type);
  UPDATE public.attempts
  SET status = 'suspended', violation_count = violation_count + 1, resume_allowed = false
  WHERE id = a.id;
END
$$;

CREATE OR REPLACE FUNCTION public.resume_exam_after_warning(_hash text, _version integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.attempts;
  last_violation public.violations;
BEGIN
  SELECT * INTO a FROM public.attempts WHERE token_hash = _hash FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION 'Invalid session'; END IF;

  IF a.status = 'in_progress' AND a.resume_version = _version + 1 THEN
    UPDATE public.attempts SET resume_allowed = true WHERE id = a.id;
    RETURN;
  END IF;
  IF a.status <> 'suspended' OR a.resume_version <> _version THEN
    RAISE EXCEPTION 'Ujian tidak sedang menunggu peringatan';
  END IF;
  IF a.deadline_at IS NULL OR a.deadline_at <= now() THEN
    RAISE EXCEPTION 'Waktu ujian telah berakhir';
  END IF;

  SELECT * INTO last_violation
  FROM public.violations
  WHERE attempt_id = a.id
  ORDER BY occurred_at DESC
  LIMIT 1;
  IF last_violation.id IS NULL OR last_violation.type = 'page_exit' THEN
    RAISE EXCEPTION 'Keluar atau membuka ulang ujian memerlukan verifikasi guru';
  END IF;
  IF last_violation.occurred_at > now() - interval '30 seconds' THEN
    RAISE EXCEPTION 'Tunggu sampai hitung mundur selesai';
  END IF;

  PERFORM set_config('app.allow_student_resume', 'true', true);
  UPDATE public.attempts
  SET status = 'in_progress', resume_allowed = true
  WHERE id = a.id;
END
$$;

REVOKE ALL ON FUNCTION public.lock_exam_exit(text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_exam_exit(text, text, integer) TO service_role;
REVOKE ALL ON FUNCTION public.resume_exam_after_warning(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resume_exam_after_warning(text, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
