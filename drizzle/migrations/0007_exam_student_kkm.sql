-- Migration: add per-student KKM override for exams
-- When set, this overrides the exam's global KKM for that specific student.
-- NULL means use the exam's global KKM.
ALTER TABLE public.exam_students ADD COLUMN kkm int DEFAULT NULL CHECK (kkm between 0 and 100);
