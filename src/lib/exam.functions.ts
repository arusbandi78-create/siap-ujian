import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  batches,
  canResumeAfterExit,
  filterStudentsForExam,
  readAllRows,
  seededShuffle,
  selectExamQuestions,
  selectRetryExamQuestions,
  shouldContinueForKkm,
} from "./exam-rules";
import { MEDIA_BUCKET, parseMedia, type PlayableMedia } from "./question-media";

/* eslint-disable @typescript-eslint/no-explicit-any */

const tokenSchema = z.object({ token: z.string().min(20).max(200) });

async function getAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function loadAttempt(token: string) {
  const db = await getAdmin();
  const { data, error } = await db
    .from("attempts")
    .select("*, exams(*), students(full_name, username, class_name)")
    .eq("token_hash", await sha256(token))
    .maybeSingle();
  if (error) throw new Error("Gagal memuat sesi ujian.");
  if (!data) throw new Error("Sesi tidak valid. Silakan masuk kembali.");
  return { db, a: data as any };
}

async function submitAttempt(db: any, attemptId: string, at?: string, alreadyGraded = false) {
  if (!alreadyGraded) {
    const { error } = await db.rpc("grade_attempt", { _attempt: attemptId });
    if (error) throw new Error("Gagal menghitung nilai ujian.");
  }
  const { error } = await db
    .from("attempts")
    .update({ status: "submitted", submitted_at: at ?? new Date().toISOString() })
    .eq("id", attemptId)
    .neq("status", "submitted");
  if (error) throw new Error("Gagal mengirim hasil ujian.");
}

async function gradeAndReadKkm(db: any, a: any): Promise<{ score: number; kkm: number }> {
  const [gradeResult, studentSettings] = await Promise.all([
    db.rpc("grade_attempt", { _attempt: a.id }),
    db
      .from("exam_students")
      .select("kkm")
      .eq("exam_id", a.exam_id)
      .eq("student_id", a.student_id)
      .maybeSingle(),
  ]);
  if (gradeResult.error) throw new Error("Gagal menghitung nilai ujian.");
  if (studentSettings.error) throw new Error("Gagal memuat KKM siswa.");
  const { data: fresh, error: scoreError } = await db
    .from("attempts")
    .select("score")
    .eq("id", a.id)
    .single();
  if (scoreError || !fresh) throw new Error("Gagal memuat hasil penilaian.");

  return {
    score: Number(fresh.score ?? 0),
    kkm: studentSettings.data?.kkm == null ? Number(a.exams.kkm ?? 0) : Number(studentSettings.data.kkm),
  };
}

/** Auto-submit at the deadline unless a KKM-required attempt is still below its threshold. */
async function finalizeIfExpired(db: any, a: any, deferKkmCheck = false): Promise<string> {
  if ((a.status === "in_progress" || a.status === "suspended") && a.deadline_at) {
    if (Date.now() >= new Date(a.deadline_at).getTime()) {
      if (a.exams.require_kkm) {
        if (deferKkmCheck) return a.status;
        const { score, kkm } = await gradeAndReadKkm(db, a);
        if (shouldContinueForKkm(true, score, kkm)) return a.status;
        await submitAttempt(db, a.id, a.deadline_at, true);
      } else {
        await submitAttempt(db, a.id, a.deadline_at);
      }
      a.status = "submitted";
    }
  }
  return a.status;
}

function examPublic(e: any) {
  return {
    title: e.title,
    subject: e.subject,
    instructions: e.instructions,
    duration_minutes: e.duration_minutes,
    start_at: e.start_at,
    end_at: e.end_at,
    kkm: e.kkm,
    require_kkm: e.require_kkm,
    require_fullscreen: e.require_fullscreen,
    max_violations: e.max_violations,
    violation_action: e.violation_action as "warn" | "suspend" | "submit",
    show_results: e.show_results,
  };
}

export const studentLogin = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        code: z.string().trim().min(4).max(12),
        full_name: z.string().trim().min(2).max(120),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const db = await getAdmin();
    const { data: rows, error } = await db.rpc("verify_student_login", {
      _code: data.code,
      _full_name: data.full_name,
    });
    if (error) throw new Error("Gagal memverifikasi. Coba lagi.");
    const row = (rows as any[])?.[0];
    if (!row) return { ok: false as const, message: "Kode ujian atau nama tidak ditemukan." };

    const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
    const token_hash = await sha256(token);
    const { data: existing } = await db
      .from("attempts")
      .select("id")
      .eq("exam_id", row.exam_id)
      .eq("student_id", row.student_id)
      .maybeSingle();
    if (existing) {
      await db.from("attempts").update({ token_hash }).eq("id", existing.id);
    } else {
      const { error: insErr } = await db
        .from("attempts")
        .insert({ exam_id: row.exam_id, student_id: row.student_id, token_hash });
      if (insErr) throw new Error("Gagal membuat sesi ujian.");
    }
    return { ok: true as const, token };
  });

export const getStudentsByCode = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ code: z.string().trim().min(4).max(12) }).parse(d))
  .handler(async ({ data }) => {
    const db = await getAdmin();
    const { data: exam, error: examError } = await db
      .from("exams")
      .select("id, teacher_id, restrict_to_classes, allowed_classes")
      .eq("code", data.code.toUpperCase())
      .eq("is_active", true)
      .maybeSingle();
    if (examError) throw new Error("Gagal memuat ujian.");
    if (!exam) {
      return {
        ok: false as const,
        message: "Kode ujian tidak ditemukan.",
        students: [] as { full_name: string; class_name: string }[],
      };
    }
    const [
      { data: students, error: studentsError },
      { data: individualRows, error: individualError },
    ] = await Promise.all([
      db
        .from("students")
        .select("id, full_name, class_name")
        .eq("teacher_id", exam.teacher_id)
        .order("full_name"),
      db.from("exam_students").select("student_id, question_count").eq("exam_id", exam.id),
    ]);
    if (studentsError || individualError) throw new Error("Gagal memuat daftar siswa.");
    const excludedStudentIds = new Set(
      (individualRows ?? [])
        .filter((row: { question_count: number | null }) => row.question_count === 0)
        .map((row: { student_id: string }) => row.student_id),
    );
    const allowedStudentIds = new Set(
      (individualRows ?? [])
        .filter((row: { question_count: number | null }) => row.question_count !== 0)
        .map((row: { student_id: string }) => row.student_id),
    );
    const eligibleStudents = filterStudentsForExam(
      students ?? [],
      Boolean(exam.restrict_to_classes),
      exam.allowed_classes,
      allowedStudentIds,
      excludedStudentIds,
    );
    return {
      ok: true as const,
      students: eligibleStudents.map(({ full_name, class_name }) => ({ full_name, class_name })),
    };
  });

export const getExamInfo = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.parse(d))
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    const status = await finalizeIfExpired(db, a);
    const { count } = await db
      .from("exam_questions")
      .select("question_id", { count: "exact", head: true })
      .eq("exam_id", a.exam_id);
    // Gunakan jumlah soal per-siswa jika di-override, fallback ke jumlah soal ujian global.
    let studentQCount = a.exams.question_count;
    const { data: esQ } = await db
      .from("exam_students")
      .select("question_count")
      .eq("exam_id", a.exam_id)
      .eq("student_id", a.student_id)
      .maybeSingle();
    if (esQ?.question_count != null) studentQCount = Number(esQ.question_count);
    const total = studentQCount != null ? Math.min(studentQCount, count ?? 0) : (count ?? 0);
    let lastViolationType: string | null = null;
    if (status === "suspended") {
      const { data: lastViolation, error: violationError } = await db
        .from("violations")
        .select("type")
        .eq("attempt_id", a.id)
        .order("occurred_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (violationError) throw new Error("Gagal memuat status pelanggaran.");
      lastViolationType = lastViolation?.type ?? null;
    }
    return {
      status: status as "ready" | "in_progress" | "suspended" | "submitted",
      serverNow: new Date().toISOString(),
      deadline_at: a.deadline_at as string | null,
      violation_count: a.violation_count as number,
      resume_version: a.resume_version as number,
      last_violation_type: lastViolationType,
      student: a.students as { full_name: string; username: string; class_name: string },
      exam: examPublic(a.exams),
      total_questions: total,
    };
  });

export const startExam = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.parse(d))
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    const e = a.exams;
    // Gunakan jumlah soal per-siswa jika di-override, fallback ke jumlah soal ujian global.
    let studentQCount = e.question_count;
    const { data: esQ } = await db
      .from("exam_students")
      .select("question_count")
      .eq("exam_id", a.exam_id)
      .eq("student_id", a.student_id)
      .maybeSingle();
    if (esQ?.question_count != null) studentQCount = Number(esQ.question_count);
    if (studentQCount === 0 && a.status !== "submitted") {
      throw new Error("Kamu tidak ditugaskan mengikuti ujian ini. Hubungi guru.");
    }
    if (a.status === "in_progress" && !a.resume_allowed) {
      const { lockExamExit } = await import("./exam-exit.server");
      await lockExamExit(data.token, "page_exit", a.resume_version);
      a.status = "suspended";
    }
    let status = await finalizeIfExpired(db, a);
    if (status === "submitted") return { status: "submitted" as const };
    if (status === "suspended") return { status: "suspended" as const, violation_count: a.violation_count };

    const now = Date.now();
    if (status === "ready") {
      if (!e.is_active) throw new Error("Ujian tidak aktif.");
      if (now < new Date(e.start_at).getTime()) throw new Error("Ujian belum dimulai. Tunggu sesuai jadwal.");
      if (now >= new Date(e.end_at).getTime()) throw new Error("Jadwal ujian sudah berakhir.");
      const eq = await readAllRows((from, to) => db.from("exam_questions").select("question_id, position").eq("exam_id", e.id).order("position").order("question_id").range(from, to));
      const questionIds = eq.map((r: any) => r.question_id);
      const seed = a.resume_version === 0 ? a.id : `${a.id}:${a.resume_version}`;
      const ids =
        a.resume_version > 0
          ? selectRetryExamQuestions(questionIds, studentQCount, seed, a.question_order ?? [])
          : selectExamQuestions(questionIds, studentQCount, e.shuffle_questions, seed);
      const deadline = Math.min(now + e.duration_minutes * 60000, new Date(e.end_at).getTime());
      const { data: upd } = await db
        .from("attempts")
        .update({
          status: "in_progress",
          question_order: ids,
          started_at: new Date(now).toISOString(),
          deadline_at: new Date(deadline).toISOString(),
        })
        .eq("id", a.id)
        .eq("status", "ready")
        .select("*")
        .maybeSingle();
      if (upd) Object.assign(a, upd);
      else Object.assign(a, (await db.from("attempts").select("*").eq("id", a.id).single()).data);
      status = a.status;
    }

    await db.from("attempts").update({ resume_allowed: false }).eq("id", a.id).eq("status", "in_progress");
    const ids: string[] = a.question_order ?? [];
    const qs: any[] = [];
    for (const group of batches(ids)) {
      const { data: rows, error } = await db.from("questions").select("id, teacher_id, type, prompt, options, media, option_media, points").in("id", group).eq("teacher_id", e.teacher_id);
      if (error) throw new Error("Gagal memuat soal.");
      qs.push(...(rows ?? []));
    }
    const byId = new Map((qs ?? []).map((q: any) => [q.id, q]));
    const paths = [...new Set<string>(qs.flatMap((q) => [q.media, ...(Array.isArray(q.option_media) ? q.option_media : [])].map(parseMedia).filter((m) => m && m.kind !== "youtube" && m.path.startsWith(`${e.teacher_id}/`)).map((m) => m && m.kind !== "youtube" ? m.path : "")))];
    const urls = new Map<string, string>();
    const ttl = Math.max(3600, Math.min(86400 * 7, Math.ceil((new Date(a.deadline_at).getTime() - Date.now()) / 1000) + 3600));
    for (const group of batches(paths)) {
      const { data: signed, error } = await db.storage.from(MEDIA_BUCKET).createSignedUrls(group, ttl);
      if (error) throw new Error("Gagal memuat media soal.");
      for (const item of signed ?? []) if (item.path && item.signedUrl) urls.set(item.path, item.signedUrl);
    }
    const playable = (value: unknown): PlayableMedia | null => {
      const media = parseMedia(value);
      if (!media || media.kind === "youtube") return media;
      const raw = urls.get(media.path);
      if (!raw) return null;
      const browserUrl = import.meta.env['VITE_SUPABASE_URL'];
      const url = new URL(raw);
      return { ...media, src: `${browserUrl}${url.pathname}${url.search}` };
    };
    const questions = ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((q: any) => {
        let opts = (q.options as string[]).map((text, i) => ({ i, text, media: playable(q.option_media?.[i]) }));
        if (q.type === "pg" && e.shuffle_options) opts = seededShuffle(opts, a.id + q.id);
        return { id: q.id as string, type: q.type as "pg" | "isian" | "bs" | "uraian", prompt: q.prompt as string, media: playable(q.media), options: opts, points: q.points as number };
      });
    const ans = await readAllRows((from, to) => db.from("answers").select("question_id, value, flagged").eq("attempt_id", a.id).order("question_id").range(from, to));
    return {
      status: status as "in_progress",
      serverNow: new Date().toISOString(),
      deadline_at: a.deadline_at as string,
      violation_count: a.violation_count as number,
      resume_version: a.resume_version as number,
      exam: examPublic(e),
      questions,
      answers: (ans ?? []) as { question_id: string; value: string | number | boolean | null; flagged: boolean }[],
    };
  });

const answerValue = z.union([z.number().int().min(0).max(20), z.boolean(), z.string().max(5000), z.null()]);

export const saveAnswers = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    tokenSchema
      .extend({
        answers: z
          .array(z.object({ question_id: z.string().uuid(), value: answerValue, flagged: z.boolean() }))
          .max(200),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    const deferKkmCheck =
      a.status === "in_progress" &&
      a.exams.require_kkm &&
      a.deadline_at &&
      Date.now() >= new Date(a.deadline_at).getTime();
    const status = await finalizeIfExpired(db, a, deferKkmCheck);
    if (status !== "in_progress") return { status, saved: 0 };
    const allowed = new Set<string>(a.question_order ?? []);
    const rows = data.answers
      .filter((x) => allowed.has(x.question_id))
      .map((x) => ({
        attempt_id: a.id,
        question_id: x.question_id,
        value: x.value as any,
        flagged: x.flagged,
        updated_at: new Date().toISOString(),
      }));
    if (rows.length) {
      const { error } = await db.from("answers").upsert(rows, { onConflict: "attempt_id,question_id" });
      if (error) throw new Error("Gagal menyimpan jawaban.");
    }
    await db.from("attempts").update({ last_seen_at: new Date().toISOString() }).eq("id", a.id);
    const finalStatus = deferKkmCheck ? await finalizeIfExpired(db, a) : status;
    return { status: finalStatus, saved: rows.length };
  });

export const logViolation = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.extend({ type: z.enum(["tab_hidden", "window_blur", "exit_fullscreen", "navigation", "page_exit"]), version: z.number().int().min(0) }).parse(d))
  .handler(async ({ data }) => {
    const { lockExamExit } = await import("./exam-exit.server");
    await lockExamExit(data.token, data.type, data.version);
    const { db, a } = await loadAttempt(data.token);
    const status = await finalizeIfExpired(db, a);
    return { status, count: a.violation_count as number, max: a.exams.max_violations as number };
  });

export const resumeExamAfterWarning = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.extend({ version: z.number().int().min(0) }).parse(d))
  .handler(async ({ data }) => {
    const db = await getAdmin();
    const { error } = await db.rpc("resume_exam_after_warning", {
      _hash: await sha256(data.token),
      _version: data.version,
    });
    if (error) throw new Error(error.message || "Ujian belum dapat dilanjutkan.");
    return { ok: true as const };
  });

export const resumeExamAfterExit = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.extend({ version: z.number().int().min(0) }).parse(d))
  .handler(async ({ data }) => {
    const db = await getAdmin();
    const { error } = await db.rpc("resume_exam_after_exit", {
      _hash: await sha256(data.token),
      _version: data.version,
    });
    if (error) throw new Error(error.message || "Ujian belum dapat dilanjutkan.");
    return { ok: true as const };
  });

export const submitExam = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.parse(d))
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    const status = await finalizeIfExpired(db, a);
    if (status === "submitted") return { status: "submitted" as const };
    if (status !== "in_progress") throw new Error("Ujian tidak dapat dikirim saat ini.");

    const e = a.exams as any;
    // Jika guru mengaktifkan syarat KKM, hitung nilai terlebih dahulu dan
    // terima pengumpulan hanya jika nilai sudah mencapai atau melebihi KKM.
    let alreadyGraded = false;
    if (e.require_kkm) {
      const { score, kkm } = await gradeAndReadKkm(db, a);
      if (score < kkm) {
        throw new Error(
          `Tidak dapat mengirim jawaban: nilai kamu ${score} masih di bawah KKM ${kkm}. Periksa kembali jawaban atau hubungi guru untuk bantuan.`
        );
      }
      alreadyGraded = true;
    }

    await submitAttempt(db, a.id, undefined, alreadyGraded);
    return { status: "submitted" as const };
  });

export const checkKKM = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.parse(d))
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    if (a.status !== "in_progress" || !a.exams.require_kkm) {
      throw new Error("Pemeriksaan KKM tidak tersedia.");
    }
    const { score, kkm } = await gradeAndReadKkm(db, a);
    if (
      a.deadline_at &&
      Date.now() >= new Date(a.deadline_at).getTime() &&
      !shouldContinueForKkm(true, score, kkm)
    ) {
      await submitAttempt(db, a.id, a.deadline_at, true);
      a.status = "submitted";
    }
    return { score, kkm, passed: score >= kkm };
  });

export const reviewAnswer = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.extend({ question_id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    await finalizeIfExpired(db, a);
    if (a.status !== "in_progress" || !a.exams.require_kkm) {
      throw new Error("Tinjauan jawaban tidak tersedia.");
    }

    const { error: gradeError } = await db.rpc("grade_attempt", { _attempt: a.id });
    if (gradeError) throw new Error("Gagal memvalidasi jawaban.");
    const { data: fresh, error: scoreError } = await db
      .from("attempts")
      .select("score")
      .eq("id", a.id)
      .single();
    if (scoreError) throw new Error("Gagal memeriksa nilai ujian.");

    let kkm = Number(a.exams.kkm ?? 0);
    const { data: examStudent, error: examStudentError } = await db
      .from("exam_students")
      .select("kkm")
      .eq("exam_id", a.exam_id)
      .eq("student_id", a.student_id)
      .maybeSingle();
    if (examStudentError) throw new Error("Gagal memeriksa batas nilai ujian.");
    if (examStudent?.kkm != null) kkm = Number(examStudent.kkm);
    if (Number(fresh?.score ?? 0) >= kkm) {
      throw new Error("Tinjauan jawaban tidak tersedia untuk nilai yang sudah mencapai KKM.");
    }

    if (!(a.question_order as string[]).includes(data.question_id)) {
      throw new Error("Soal tidak ditemukan dalam ujian ini.");
    }
    const { data: question, error: questionError } = await db
      .from("questions")
      .select("type, answer")
      .eq("id", data.question_id)
      .eq("teacher_id", a.exams.teacher_id)
      .maybeSingle();
    if (questionError) throw new Error("Gagal memuat status soal.");
    if (!question) throw new Error("Soal tidak ditemukan dalam ujian ini.");

    const { data: answer, error: answerError } = await db
      .from("answers")
      .select("value, is_correct")
      .eq("attempt_id", a.id)
      .eq("question_id", data.question_id)
      .maybeSingle();
    if (answerError) throw new Error("Gagal memuat status jawaban.");

    let correctAnswer: number | boolean | string[] | string | null = null;
    if (question.type === "pg" && typeof question.answer === "number") {
      correctAnswer = question.answer;
    } else if (question.type === "bs" && typeof question.answer === "boolean") {
      correctAnswer = question.answer;
    } else if (question.type === "isian" && Array.isArray(question.answer)) {
      correctAnswer = question.answer.filter((value: unknown): value is string => typeof value === "string");
    } else if (question.type === "uraian" && typeof question.answer === "string") {
      correctAnswer = question.answer;
    }

    if (!answer || answer.value == null) return { result: "unanswered" as const, correctAnswer };
    if (question.type === "uraian") return { result: "manual" as const, correctAnswer };
    if (answer.is_correct == null) throw new Error("Jawaban belum dapat divalidasi.");
    return {
      result: answer.is_correct ? ("correct" as const) : ("incorrect" as const),
      correctAnswer,
    };
  });

export const resetAttempt = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.parse(d))
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    // Clear answers and reset attempt to ready status
    const { error: answerError } = await db.from("answers").delete().eq("attempt_id", a.id);
    if (answerError) throw new Error("Gagal menghapus jawaban percobaan sebelumnya.");
    const { error: attemptError } = await db.from("attempts").update({
      status: "ready",
      started_at: null,
      deadline_at: null,
      violation_count: 0,
      resume_version: a.resume_version + 1,
    }).eq("id", a.id);
    if (attemptError) throw new Error("Gagal mereset percobaan ujian.");
    return { ok: true as const, resume_version: a.resume_version + 1 };
  });

export const getResult = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => tokenSchema.parse(d))
  .handler(async ({ data }) => {
    const { db, a } = await loadAttempt(data.token);
    let reopenedForKkm = false;
    if (a.status === "submitted" && a.exams.require_kkm) {
      const { score, kkm } = await gradeAndReadKkm(db, a);
      if (shouldContinueForKkm(true, score, kkm)) {
        let resumeAllowed = a.violation_count === 0;
        if (!resumeAllowed) {
          const { data: lastViolation, error: violationError } = await db
            .from("violations")
            .select("type")
            .eq("attempt_id", a.id)
            .order("occurred_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (violationError) throw new Error("Gagal memuat status pelanggaran.");
          resumeAllowed = canResumeAfterExit(lastViolation?.type ?? null);
        }
        const status = resumeAllowed ? "in_progress" : "suspended";
        const { data: reopened, error } = await db
          .from("attempts")
          .update({
            status,
            submitted_at: null,
            resume_allowed: resumeAllowed,
            resume_version: a.resume_version + 1,
          })
          .eq("id", a.id)
          .eq("status", "submitted")
          .select("id")
          .maybeSingle();
        if (error) throw new Error("Gagal melanjutkan ujian yang belum mencapai KKM.");
        if (reopened) {
          a.status = status;
          a.submitted_at = null;
          a.resume_allowed = resumeAllowed;
          a.resume_version += 1;
          reopenedForKkm = true;
        }
      }
    }
    if (!reopenedForKkm) await finalizeIfExpired(db, a);
    const base = {
      status: a.status as string,
      title: a.exams.title as string,
      student: a.students.full_name as string,
      submitted_at: a.submitted_at as string | null,
      require_kkm: Boolean(a.exams.require_kkm),
      require_fullscreen: Boolean(a.exams.require_fullscreen),
    };
    if (a.status !== "submitted" || !a.exams.show_results) return { ...base, visible: false as const };
    const { data: fresh } = await db.from("attempts").select("score").eq("id", a.id).single();
    const score = Number(fresh?.score ?? 0);

    // Gunakan KKM per-siswa jika diatur, fallback ke KKM ujian global.
    let kkm = Number(a.exams.kkm ?? 0);
    const { data: es } = await db
      .from("exam_students")
      .select("kkm")
      .eq("exam_id", a.exam_id)
      .eq("student_id", a.student_id)
      .maybeSingle();
    if (es?.kkm != null) kkm = Number(es.kkm);

    return { ...base, visible: true as const, score, kkm, passed: score >= kkm };
  });
