CREATE OR REPLACE FUNCTION public.attempt_below_required_kkm(_attempt uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT e.require_kkm
      AND COALESCE(a.score, 0) < COALESCE(es.kkm, e.kkm, 0)
    FROM public.attempts a
    JOIN public.exams e ON e.id = a.exam_id
    LEFT JOIN public.exam_students es
      ON es.exam_id = a.exam_id AND es.student_id = a.student_id
    WHERE a.id = _attempt
  ), false)
$$;

REVOKE ALL ON FUNCTION public.attempt_below_required_kkm(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attempt_below_required_kkm(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.teacher_resume_attempt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'suspended' AND NEW.status = 'in_progress' THEN
    IF auth.uid() IS NULL THEN
      IF current_setting('app.allow_student_resume', true) IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION 'Teacher approval required';
      END IF;
    ELSIF NOT EXISTS (
      SELECT 1 FROM public.exams WHERE id = NEW.exam_id AND teacher_id = auth.uid()
    ) THEN
      RAISE EXCEPTION 'Teacher approval required';
    END IF;
    IF NEW.deadline_at <= now() AND NOT public.attempt_below_required_kkm(NEW.id) THEN
      RAISE EXCEPTION 'Exam deadline passed';
    END IF;
    NEW.resume_version := OLD.resume_version + 1;
    NEW.resume_allowed := true;
  END IF;
  RETURN NEW;
END
$$;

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
  IF a.deadline_at IS NULL OR (
    a.deadline_at <= now() AND NOT public.attempt_below_required_kkm(a.id)
  ) THEN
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
  IF a.violation_count > 5 THEN
    RAISE EXCEPTION 'Batas lima peringatan terlampaui. Hubungi guru untuk verifikasi.';
  END IF;
  IF a.deadline_at IS NULL OR (
    a.deadline_at <= now() AND NOT public.attempt_below_required_kkm(a.id)
  ) THEN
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

REVOKE ALL ON FUNCTION public.resume_exam_after_exit(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resume_exam_after_exit(text, integer) TO service_role;
REVOKE ALL ON FUNCTION public.resume_exam_after_warning(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resume_exam_after_warning(text, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
