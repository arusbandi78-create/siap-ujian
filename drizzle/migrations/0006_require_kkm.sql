-- Migration: add require_kkm setting to exams
-- When enabled, students cannot submit their answers unless their score
-- reaches or exceeds the exam KKM (Kriteria Ketuntasan Minimal).
ALTER TABLE public.exams ADD COLUMN require_kkm boolean NOT NULL DEFAULT false;
