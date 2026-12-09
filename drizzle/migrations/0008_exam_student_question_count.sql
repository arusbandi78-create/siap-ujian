-- Migration: add per-student question count override for exams
-- When set, this overrides the exam's global question_count for that specific student.
-- NULL means use the exam's global jumlah soal per siswa.
ALTER TABLE public.exam_students ADD COLUMN question_count int DEFAULT NULL CHECK (question_count >= 1);
