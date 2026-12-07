-- Migration: add class and student restriction for exams
-- Add allowed_classes column to exams
ALTER TABLE public.exams ADD COLUMN allowed_classes text[] DEFAULT NULL;
ALTER TABLE public.exams ADD COLUMN restrict_to_classes boolean NOT NULL DEFAULT false;

-- Create exam_students table for individual student allowances
CREATE TABLE public.exam_students (
  exam_id uuid NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (exam_id, student_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.exam_students TO authenticated;
GRANT ALL ON public.exam_students TO service_role;
ALTER TABLE public.exam_students ENABLE ROW LEVEL SECURITY;
CREATE POLICY "teacher own exam students" ON public.exam_students FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.exams e WHERE e.id = exam_id AND e.teacher_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.exams e WHERE e.id = exam_id AND e.teacher_id = auth.uid()));

-- Update verify_student_login to check class/student restrictions
DROP FUNCTION IF EXISTS public.verify_student_login(text,text);
CREATE OR REPLACE FUNCTION public.verify_student_login(_code text, _full_name text)
returns table (student_id uuid, exam_id uuid) language sql stable security definer set search_path = public as $$
  select s.id, e.id from public.exams e
  join public.students s on s.teacher_id = e.teacher_id
  where upper(e.code) = upper(_code) and e.is_active
    and lower(s.full_name) = lower(trim(_full_name))
    and (
      -- No restriction
      (not e.restrict_to_classes and e.allowed_classes IS NULL)
      -- Class restriction: student's class is in allowed_classes
      or (e.restrict_to_classes and e.allowed_classes IS NOT NULL and s.class_name = ANY(e.allowed_classes))
      -- Individual student allowance
      or EXISTS (select 1 from public.exam_students es where es.exam_id = e.id and es.student_id = s.id)
    )
  limit 1
$$;
revoke execute on function public.verify_student_login(text,text) from public, anon, authenticated;
grant execute on function public.verify_student_login(text,text) to service_role;