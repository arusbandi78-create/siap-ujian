-- Zero assigned questions means the student is excluded from the exam.
ALTER TABLE public.exam_students
  DROP CONSTRAINT IF EXISTS exam_students_question_count_check;

ALTER TABLE public.exam_students
  ADD CONSTRAINT exam_students_question_count_check
  CHECK (question_count IS NULL OR question_count >= 0);

CREATE OR REPLACE FUNCTION public.verify_student_login(_code text, _full_name text)
RETURNS TABLE (student_id uuid, exam_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, e.id
  FROM public.exams e
  JOIN public.students s ON s.teacher_id = e.teacher_id
  WHERE upper(e.code) = upper(_code)
    AND e.is_active
    AND lower(s.full_name) = lower(trim(_full_name))
    AND NOT EXISTS (
      SELECT 1
      FROM public.exam_students es
      WHERE es.exam_id = e.id
        AND es.student_id = s.id
        AND es.question_count = 0
    )
    AND (
      (NOT e.restrict_to_classes AND e.allowed_classes IS NULL)
      OR (
        e.restrict_to_classes
        AND e.allowed_classes IS NOT NULL
        AND s.class_name = ANY(e.allowed_classes)
      )
      OR EXISTS (
        SELECT 1
        FROM public.exam_students es
        WHERE es.exam_id = e.id
          AND es.student_id = s.id
      )
    )
  LIMIT 1
$$;

REVOKE EXECUTE ON FUNCTION public.verify_student_login(text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_student_login(text, text) TO service_role;
