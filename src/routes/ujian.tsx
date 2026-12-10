import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Clock, Flag, ChevronLeft, ChevronRight, ShieldAlert, WifiOff, Maximize, Send, AlertTriangle } from "lucide-react";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import {
  getExamInfo,
  checkKKM,
  reviewAnswer,
  logViolation,
  resumeExamAfterWarning,
  resumeExamAfterExit,
  resetAttempt,
  saveAnswers,
  startExam,
  submitExam,
} from "@/lib/exam.functions";
import { studentSession, backupKey, examCacheKey, pendingSubmitKey, clearExamCache, exitLockKey, activeExamKey, retryExamKey } from "@/lib/student-session";
import { OfflineHelp, SyncStatus } from "@/components/OfflineHelp";
import { useExamGuard, enterFullscreen, exitFullscreen, type ViolationType } from "@/hooks/use-exam-guard";
import { batches, canResumeAfterExit } from "@/lib/exam-rules";
import { fmtDate } from "@/lib/labels";
import { prepareExamAlarm, playExamAlarm, stopExamAlarm, releaseExamAlarm } from "@/lib/exam-alarm";
import { VolumeX } from "lucide-react";
import { QuestionMediaView } from "@/components/QuestionMedia";

export const Route = createFileRoute("/ujian")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Ujian Berlangsung — SiapUjian" },
      { name: "description", content: "Halaman pengerjaan ujian siswa." },
      { property: "og:title", content: "Ujian — SiapUjian" },
      { property: "og:description", content: "Halaman pengerjaan ujian siswa." },
      { name: "robots", content: "noindex" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: UjianPage,
});

type Info = Awaited<ReturnType<typeof getExamInfo>>;
type StartRes = Awaited<ReturnType<typeof startExam>>;
type Started = Extract<StartRes, { status: "in_progress" }>;
type Val = number | boolean | string | null;
type Ans = Record<string, { value: Val; flagged: boolean }>;

type Cached = { info: Info; exam: Started; offset: number };

const isNetworkError = (e: unknown) =>
  !navigator.onLine || e instanceof TypeError || /fetch|network|failed to/i.test((e as Error)?.message ?? "");

function readCache(token: string): Cached | null {
  try { return JSON.parse(localStorage.getItem(examCacheKey(token)) ?? "null") as Cached | null; } catch { return null; }
}

function UjianPage() {
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [phase, setPhase] = useState<"loading" | "instructions" | "exam" | "warning" | "suspended" | "offline">("loading");
  const [exam, setExam] = useState<Started | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [warningUntil, setWarningUntil] = useState<number | null>(null);
  const selfResumableViolationVersion = useRef<number | null>(null);
  const currentAttemptVersion = useRef<number | null>(null);
  currentAttemptVersion.current = exam?.resume_version ?? info?.resume_version ?? null;
  const fInfo = useServerFn(getExamInfo);
  const fStart = useServerFn(startExam);
  const fReset = useServerFn(resetAttempt);
  const fResumeAfterWarning = useServerFn(resumeExamAfterWarning);
  const fResumeAfterExit = useServerFn(resumeExamAfterExit);

  const showViolationWarning = useCallback((type: ViolationType, version: number) => {
    selfResumableViolationVersion.current = type === "page_exit" ? null : version;
    if (type === "page_exit") {
      setPhase("suspended");
      void exitFullscreen();
      return;
    }
    setWarningUntil(Date.now() + 30_000);
    setPhase("warning");
    void exitFullscreen();
  }, []);

  const retryExam = useCallback(async () => {
    if (!token || !info) return;
    setPhase("loading");
    try {
      await fReset({ data: { token } });
      clearExamCache(token);
      prepareExamAlarm();
      const result = await fStart({ data: { token } });
      if (result.status === "submitted") {
        navigate({ to: "/selesai" });
        return;
      }
      if (result.status === "suspended") {
        setPhase("suspended");
        return;
      }
      const started = result as Started;
      const nextInfo = {
        ...info,
        status: "in_progress" as const,
        violation_count: started.violation_count,
        resume_version: started.resume_version,
      };
      const offset = new Date(started.serverNow).getTime() - Date.now();
      localStorage.setItem(
        examCacheKey(token),
        JSON.stringify({ info: nextInfo, exam: started, offset } satisfies Cached),
      );
      setInfo(nextInfo);
      setExam(started);
      setOfflineMode(false);
      setPhase("exam");
      toast.success("Ujian ulang dimulai.");
    } catch (error) {
      toast.error((error as Error).message || "Gagal memulai ujian ulang. Coba lagi.");
      try {
        const currentInfo = await fInfo({ data: { token } });
        setInfo(currentInfo);
        if (currentInfo.status === "submitted") {
          navigate({ to: "/selesai" });
          return;
        }
        if (currentInfo.status === "suspended") {
          setPhase("suspended");
          return;
        }
        setPhase("instructions");
      } catch {
        setPhase("offline");
      }
    }
  }, [token, info, fReset, fStart, fInfo, navigate]);

  const resumeAfterWarning = useCallback(async () => {
    if (!token || !info || warningUntil === null || Date.now() < warningUntil) return;
    try {
      if (info.exam.require_fullscreen && !document.fullscreenElement) {
        const entered = await enterFullscreen();
        if (!entered) {
          toast.error("Layar penuh wajib untuk melanjutkan ujian. Coba lagi atau hubungi guru.");
          return;
        }
      }
      await fResumeAfterWarning({ data: { token, version: info.resume_version } });
      localStorage.removeItem(exitLockKey(token));
      localStorage.removeItem(activeExamKey(token));
      const result = await fStart({ data: { token } });
      if (result.status === "submitted") {
        clearExamCache(token);
        navigate({ to: "/selesai" });
        return;
      }
      if (result.status !== "in_progress") {
        setPhase("suspended");
        return;
      }
      setExam(result as Started);
      setInfo({
        ...info,
        status: "in_progress",
        violation_count: (result as Started).violation_count,
        resume_version: (result as Started).resume_version,
      });
      setWarningUntil(null);
      setPhase("exam");
      toast.success("Silakan lanjutkan ujian. Pelanggaran tetap tercatat.");
    } catch (e) {
      const message = (e as Error).message || "Ujian belum dapat dilanjutkan. Coba lagi.";
      if (message.includes("Keluar atau membuka ulang ujian memerlukan verifikasi guru")) {
        void exitFullscreen();
        setPhase("suspended");
      } else toast.error(message);
    }
  }, [token, info, warningUntil, fResumeAfterWarning, fStart, navigate]);

  useEffect(() => () => releaseExamAlarm(), []);

  const load = useCallback((t: string) => {
    setPhase("loading");
    fInfo({ data: { token: t } })
      .then(async (i) => {
        setInfo(i);
        setOfflineMode(false);
        if (localStorage.getItem(retryExamKey(t)) === "1") {
          localStorage.removeItem(retryExamKey(t));
          if (i.total_questions === 0) {
            toast.error("Kamu tidak ditugaskan mengikuti ujian ini. Hubungi guru.");
            setPhase("instructions");
            return;
          }
          try {
            const result = await fStart({ data: { token: t } });
            if (result.status === "submitted") {
              navigate({ to: "/selesai" });
              return;
            }
            if (result.status === "suspended") {
              setPhase("suspended");
              return;
            }
            const started = result as Started;
            const retryInfo = {
              ...i,
              status: "in_progress" as const,
              violation_count: started.violation_count,
              resume_version: started.resume_version,
            };
            const offset = new Date(started.serverNow).getTime() - Date.now();
            localStorage.setItem(
              examCacheKey(t),
              JSON.stringify({ info: retryInfo, exam: started, offset } satisfies Cached),
            );
            setInfo(retryInfo);
            setExam(started);
            setPhase("exam");
            toast.success("Ujian ulang dimulai.");
            return;
          } catch (error) {
            if (isNetworkError(error)) setPhase("offline");
            else {
              toast.error((error as Error).message || "Gagal memulai ujian ulang.");
              setPhase("instructions");
            }
            return;
          }
        }
        if (i.status === "submitted") {
          clearExamCache(t);
          navigate({ to: "/selesai" });
        } else if (i.status === "suspended") {
          setPhase(canResumeAfterExit(i.last_violation_type) ? "instructions" : "suspended");
        } else if (localStorage.getItem(exitLockKey(t))) {
          const version = Number(localStorage.getItem(exitLockKey(t)));
          if (i.resume_version > version) { localStorage.removeItem(exitLockKey(t)); localStorage.removeItem(activeExamKey(t)); setPhase("instructions"); }
          else { void logViolation({ data: { token: t, type: "page_exit", version } }); setPhase("suspended"); }
        }
        else setPhase("instructions");
      })
      .catch((e) => {
        if (isNetworkError(e)) {
          const c = readCache(t);
          if (c) {
            setInfo(c.info); setOfflineMode(true);
            if (localStorage.getItem(exitLockKey(t)) || localStorage.getItem(activeExamKey(t))) {
              localStorage.setItem(exitLockKey(t), String(c.exam.resume_version));
              setPhase("suspended");
            } else setPhase("instructions");
          }
          else setPhase("offline");
          return;
        }
        toast.error((e as Error).message); studentSession.clear(); navigate({ to: "/" });
      });
  }, [fInfo, fStart, navigate]);

  useEffect(() => {
    const t = studentSession.get();
    if (!t) { navigate({ to: "/" }); return; }
    setToken(t);
    load(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const resumeFromCache = useCallback((t: string) => {
    const c = readCache(t);
    if (!c || localStorage.getItem(exitLockKey(t)) || localStorage.getItem(activeExamKey(t))) return false;
    // Rebuild server clock from the saved offset so the timer stays accurate offline.
    setExam({ ...c.exam, serverNow: new Date(Date.now() + c.offset).toISOString() } as Started);
    setOfflineMode(true);
    setPhase("exam");
    return true;
  }, []);

  const begin = useCallback(async () => {
    if (!token) return;
    if (info?.total_questions === 0) {
      toast.error("Kamu tidak ditugaskan mengikuti ujian ini. Hubungi guru.");
      return;
    }
    stopExamAlarm();
    prepareExamAlarm();
    if (info?.exam.require_fullscreen) {
      const ok = await enterFullscreen();
      if (!ok) { toast.error("Layar penuh wajib untuk memulai. Gunakan browser yang mendukung atau hubungi guru."); return; }
    }
    if (offlineMode && !navigator.onLine && resumeFromCache(token)) return;
    try {
      if (info?.status === "suspended" && canResumeAfterExit(info.last_violation_type)) {
        await fResumeAfterExit({ data: { token, version: info.resume_version } });
        localStorage.removeItem(exitLockKey(token));
        localStorage.removeItem(activeExamKey(token));
      }
      const r = await fStart({ data: { token } });
      if (r.status === "submitted") { clearExamCache(token); return navigate({ to: "/selesai" }); }
      if (r.status === "suspended") return setPhase("suspended");
      const started = r as Started;
      localStorage.removeItem(exitLockKey(token));
      if (info) {
        const offset = new Date(started.serverNow).getTime() - Date.now();
        localStorage.setItem(examCacheKey(token), JSON.stringify({ info: { ...info, status: "in_progress" }, exam: started, offset } satisfies Cached));
      }
      setExam(started);
      setOfflineMode(false);
      setPhase("exam");
    } catch (e) {
      if (isNetworkError(e) && resumeFromCache(token)) { toast.info("Koneksi terputus. Ujian dibuka dari data yang tersimpan di perangkat."); return; }
      await exitFullscreen();
      toast.error(isNetworkError(e) ? "Tidak ada koneksi internet. Sambungkan internet lalu coba lagi." : (e as Error).message);
    }
  }, [token, info, fStart, fResumeAfterExit, navigate, offlineMode, resumeFromCache]);

  // Suspended attempts can become self-resumable after an app exit is recorded.
  useEffect(() => {
    if (phase !== "suspended" || !token) return;
    const iv = setInterval(async () => {
      try {
        const i = await fInfo({ data: { token } });
        if (i.status === "suspended" && canResumeAfterExit(i.last_violation_type)) {
          setInfo(i);
          setPhase("instructions");
          return;
        }
        if (i.status === "in_progress" && (!localStorage.getItem(exitLockKey(token)) || i.resume_version > Number(localStorage.getItem(exitLockKey(token))))) { localStorage.removeItem(exitLockKey(token)); localStorage.removeItem(activeExamKey(token)); setInfo(i); setPhase("instructions"); toast.success("Guru telah memverifikasi. Silakan lanjutkan ujian."); }
        if (i.status === "in_progress" && localStorage.getItem(exitLockKey(token)) && i.resume_version <= Number(localStorage.getItem(exitLockKey(token)))) {
          await logViolation({ data: { token, type: "page_exit", version: Number(localStorage.getItem(exitLockKey(token))) } });
        }
        if (i.status === "submitted") navigate({ to: "/selesai" });
      } catch { /* retry */ }
    }, 8000);
    return () => clearInterval(iv);
  }, [phase, token, fInfo, navigate]);

  if (phase === "offline")
    return (
      <Center>
        <div className="max-w-md rounded-2xl border bg-card p-8 text-center shadow-soft">
          <WifiOff className="mx-auto h-14 w-14 text-destructive" />
          <h1 className="mt-4 text-2xl font-extrabold">Tidak Ada Koneksi</h1>
          <p className="mt-2 text-muted-foreground">Ujian belum pernah dibuka di perangkat ini, jadi soal belum tersimpan. Sambungkan internet (Wi-Fi atau data seluler), lalu coba lagi.</p>
          <Button className="mt-6 w-full" onClick={() => token && load(token)}>Coba Lagi</Button>
          <div className="mt-4 text-left"><OfflineHelp /></div>
        </div>
      </Center>
    );

  if (phase === "loading" || !info) return <Center><p className="text-muted-foreground">Memuat ujian…</p></Center>;

  if (phase === "suspended")
    return (
      <Center>
        <div className="max-w-md rounded-2xl border bg-card p-8 text-center shadow-soft">
          <ShieldAlert className="mx-auto h-14 w-14 text-destructive" />
          <h1 className="mt-4 text-2xl font-extrabold">Perlu Verifikasi Guru</h1>
          <p className="mt-2 text-muted-foreground">Aktivitas keluar atau pembukaan ulang ujian terdeteksi. Jawabanmu tetap aman tersimpan. Hubungi guru/pengawas untuk verifikasi agar dapat melanjutkan.</p>
          <p className="mt-4 text-xs text-muted-foreground">Halaman ini akan otomatis berlanjut setelah diverifikasi.</p>
          <Button variant="outline" className="mt-4" onClick={stopExamAlarm}><VolumeX className="h-4 w-4" /> Hentikan sirine</Button>
        </div>
      </Center>
    );

  if (phase === "warning" && warningUntil !== null)
    return <ViolationWarning until={warningUntil} onContinue={resumeAfterWarning} />;

  if (phase === "exam" && exam && token)
    return <ExamRunner
      key={exam.resume_version}
      token={token}
      exam={exam}
      onViolationDetected={showViolationWarning}
      onSuspended={(version) => {
        if (selfResumableViolationVersion.current !== version && currentAttemptVersion.current === version) {
          setPhase("suspended");
        }
      }}
      onDone={() => { exitFullscreen(); navigate({ to: "/selesai" }); }}
      onRetry={retryExam}
    />;

  const now = Date.now();
  const notYet = now < new Date(info.exam.start_at).getTime();
  const resumed =
    info.status === "in_progress" ||
    (info.status === "suspended" && canResumeAfterExit(info.last_violation_type));
  return (
    <div className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-4 py-5"><Brand /><span className="text-sm text-muted-foreground">{info.student.full_name} · {info.student.class_name}</span></header>
      <main className="mx-auto max-w-3xl px-4 pb-16">
        <div className="rounded-2xl border bg-card p-6 shadow-soft md:p-8">
          <p className="text-sm font-semibold text-primary">{info.exam.subject}</p>
          <h1 className="text-2xl font-extrabold md:text-3xl">{info.exam.title}</h1>
          <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Fact k="Jumlah soal" v={info.total_questions} />
            <Fact k="Durasi" v={`${info.exam.duration_minutes} menit`} />
            <Fact k="KKM" v={info.exam.kkm} />
            <Fact k="Jika keluar" v="Bisa lanjut sendiri" />
          </div>
          <p className="mt-4 text-sm text-muted-foreground">Jadwal: {fmtDate(info.exam.start_at)} – {fmtDate(info.exam.end_at)}</p>
          <h2 className="mt-6 font-bold">Instruksi</h2>
          <p className="mt-1 whitespace-pre-wrap text-sm">{info.exam.instructions || "Kerjakan dengan jujur."}</p>
          <ul className="mt-4 space-y-1.5 rounded-xl bg-secondary p-4 text-sm text-secondary-foreground">
            <li>• Ujian berjalan dalam mode layar penuh. Jangan berpindah tab atau jendela.</li>
            <li>
              • Jika aplikasi tertutup atau masuk ke latar belakang, ujian ditangguhkan dan
              dapat dilanjutkan sendiri saat dibuka kembali.
            </li>
            <li>• Jawaban tersimpan otomatis, juga saat koneksi terputus.</li>
            <li>• Saat waktu habis, jawaban dikirim otomatis.</li>
            <li>• Aplikasi tidak menggunakan kamera, mikrofon, atau data pribadi lain.</li>
          </ul>
          {offlineMode && (
            <p className="mt-4 flex items-start gap-2 rounded-xl border border-warning bg-warning/10 p-3 text-sm">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" /> Kamu sedang offline. Ujian dibuka dari data yang tersimpan di perangkat ini. Jawaban akan dikirim otomatis saat internet kembali.
            </p>
          )}
          <div className="mt-4"><OfflineHelp /></div>
          <Button size="lg" className="mt-6 w-full" disabled={notYet || info.total_questions === 0} onClick={begin}>
            <Maximize className="h-4 w-4" /> {info.total_questions === 0 ? "Tidak Ditugaskan" : notYet ? "Ujian belum dimulai" : resumed ? "Lanjutkan Ujian" : "Mulai Ujian"}
          </Button>
          {info.total_questions === 0 && (
            <p className="mt-3 text-center text-sm text-destructive">
              Kamu tidak ditugaskan mengikuti ujian ini. Hubungi guru jika ini keliru.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}

function ViolationWarning({ until, onContinue }: { until: number; onContinue: () => void }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return (
    <Center>
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Peringatan aktivitas ujian</AlertDialogTitle>
            <AlertDialogDescription>
              Pelanggaran aktivitas ujian tercatat. Tetap di halaman ini dan lanjutkan setelah hitung mundur selesai.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="py-3 text-center font-mono text-4xl font-bold tabular-nums" role="timer" aria-live="polite">
            00:{String(seconds).padStart(2, "0")}
          </p>
          <AlertDialogFooter>
            <Button className="w-full" disabled={seconds > 0} onClick={onContinue}>
              {seconds > 0 ? `Lanjutkan ujian dalam ${seconds} detik` : "Lanjutkan Ujian"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Center>
  );
}

function ExamRunner({ token, exam, onViolationDetected, onSuspended, onDone, onRetry }: {
  token: string;
  exam: Started;
  onViolationDetected: (type: ViolationType, version: number) => void;
  onSuspended: (version: number) => void;
  onDone: () => void;
  onRetry: () => Promise<void>;
}) {
  const fSave = useServerFn(saveAnswers);
  const fViolation = useServerFn(logViolation);
  const fSubmit = useServerFn(submitExam);
  const fCheckKKM = useServerFn(checkKKM);
  const fReviewAnswer = useServerFn(reviewAnswer);
  const bk = backupKey(token);
  const allKey = bk + "_all";

  const [answers, setAnswers] = useState<Ans>(() => {
    const a: Ans = {};
    exam.answers.forEach((x) => (a[x.question_id] = { value: x.value as Val, flagged: x.flagged }));
    try {
      Object.assign(a, JSON.parse(localStorage.getItem(allKey) ?? "{}") as Ans);
      Object.assign(a, JSON.parse(localStorage.getItem(bk) ?? "{}") as Ans);
    } catch { /* ignore */ }
    return a;
  });
  const dirty = useRef<Set<string>>(new Set(Object.keys(JSON.parse(localStorage.getItem(bk) ?? "{}"))));
  const [idx, setIdx] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const toggleSelect = (id: string) => {
    setKkmBlocked(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const [online, setOnline] = useState(() => navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [pending, setPending] = useState(dirty.current.size);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [kkmBlocked, setKkmBlocked] = useState(false);
  const [kkmResult, setKkmResult] = useState<{ score: number; kkm: number; passed: boolean } | null>(null);
  const [checkingKKM, setCheckingKKM] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewResult, setReviewResult] = useState<Awaited<ReturnType<typeof reviewAnswer>> | null>(null);
  const [checkingAnswer, setCheckingAnswer] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [waitingSubmit, setWaitingSubmit] = useState(() => localStorage.getItem(pendingSubmitKey(token)) === "1");
  const offset = useRef(new Date(exam.serverNow).getTime() - Date.now());
  const deadline = new Date(exam.deadline_at).getTime();
  const [remaining, setRemaining] = useState(deadline - (Date.now() + offset.current));
  const finished = useRef(false);
  const locked = useRef(false);
  const inFlight = useRef(false);

  const finish = useCallback(() => {
    finished.current = true;
    clearExamCache(token);
    localStorage.removeItem(allKey);
    onDone();
  }, [token, allKey, onDone]);

  const flush = useCallback(async (): Promise<boolean> => {
    if (locked.current) return false;
    if (dirty.current.size === 0) return true;
    if (inFlight.current) return false;
    inFlight.current = true;
    setSyncing(true);
    const ids = [...dirty.current];
    const payload = ids.map((id) => ({ question_id: id, value: answers[id]?.value ?? null, flagged: answers[id]?.flagged ?? false }));
    try {
      let r: Awaited<ReturnType<typeof saveAnswers>> | undefined;
      for (const group of batches(payload)) {
        r = await fSave({ data: { token, answers: group } });
        if (r.status === "suspended") { onSuspended(exam.resume_version); return false; }
        if (r.status === "submitted") { if (!finished.current) finish(); return false; }
      }
      if (!r) return true;
      ids.forEach((id) => { if (JSON.stringify(answers[id]) === JSON.stringify(answersRef.current[id])) dirty.current.delete(id); });
      const rest: Ans = {};
      dirty.current.forEach((id) => { const v = answersRef.current[id]; if (v) rest[id] = v; });
      localStorage.setItem(bk, JSON.stringify(rest));
      setPending(dirty.current.size);
      setOnline(true);
      setSavedAt(new Date());
      return true;
    } catch {
      setOnline(false);
      return false;
    } finally {
      inFlight.current = false;
      setSyncing(false);
    }
  }, [answers, fSave, token, bk, onSuspended, finish, exam.resume_version]);

  const answersRef = useRef(answers);
  answersRef.current = answers;

  const doSubmit = useCallback(async () => {
    if (finished.current || locked.current) return;
    setSubmitting(true);
    try {
      const ok = await flush();
      if (!ok) {
        if (finished.current) return;
        throw new TypeError("network");
      }
      if (exam.exam.require_kkm) {
        setCheckingKKM(true);
        const res = await fCheckKKM({ data: { token } });
        setCheckingKKM(false);
        setKkmResult(res);
        setConfirmOpen(true);
        return;
      }
      localStorage.setItem(pendingSubmitKey(token), "1");
      setWaitingSubmit(true);
      for (let i = 0; i < 3; i++) {
        try {
          await fSubmit({ data: { token } });
          finish();
          return;
        } catch (e) {
          const retryable = e instanceof TypeError || !navigator.onLine;
          if (!retryable) {
            localStorage.removeItem(pendingSubmitKey(token));
            setWaitingSubmit(false);
            toast.error((e as Error).message);
            setSubmitting(false);
            return;
          }
          if (i === 2 || !navigator.onLine) {
            toast.info("Belum ada koneksi. Jawaban aman di perangkat dan akan dikirim otomatis saat internet kembali.");
            setSubmitting(false);
            return;
          }
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    } catch (e) {
      setSubmitting(false);
      toast.error((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }, [flush, fCheckKKM, fSubmit, token, exam.exam.require_kkm, finish]);

  const handleKirimNilai = useCallback(async () => {
    setSubmitting(true);
    setConfirmOpen(false);
    setKkmResult(null);
    localStorage.setItem(pendingSubmitKey(token), "1");
    setWaitingSubmit(true);
    for (let i = 0; i < 3; i++) {
      try {
        await fSubmit({ data: { token } });
        finish();
        return;
      } catch (e) {
        const retryable = e instanceof TypeError || !navigator.onLine;
        if (!retryable) {
          localStorage.removeItem(pendingSubmitKey(token));
          setWaitingSubmit(false);
          toast.error((e as Error).message);
          setSubmitting(false);
          return;
        }
        if (i === 2 || !navigator.onLine) {
          toast.info("Belum ada koneksi. Jawaban aman di perangkat dan akan dikirim otomatis saat internet kembali.");
          setSubmitting(false);
          return;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    setSubmitting(false);
  }, [fSubmit, token, finish]);

  const handleKerjakanUlang = useCallback(async () => {
    if (locked.current) return;
    setConfirmOpen(false);
    setKkmResult(null);
    locked.current = true;
    setRetrying(true);
    try {
      await onRetry();
    } catch (e) {
      locked.current = false;
      setRetrying(false);
      toast.error((e as Error).message || "Gagal memulai ujian ulang.");
    }
  }, [onRetry]);

  const q = exam.questions[idx] ?? exam.questions[0];
  const startReview = useCallback(() => {
    setConfirmOpen(false);
    setIdx(0);
    setReviewResult(null);
    setReviewing(true);
  }, []);

  const validateReviewAnswer = useCallback(async () => {
    if (!q || checkingAnswer) return;
    setCheckingAnswer(true);
    try {
      const result = await fReviewAnswer({ data: { token, question_id: q.id } });
      setReviewResult(result);
    } catch (error) {
      toast.error((error as Error).message || "Gagal memeriksa jawaban.");
    } finally {
      setCheckingAnswer(false);
    }
  }, [q, checkingAnswer, fReviewAnswer, token]);

  // debounce save on change + periodic save (also retries pending submit)
  useEffect(() => { const t = setTimeout(() => void flush(), 1200); return () => clearTimeout(t); }, [answers, flush]);
  useEffect(() => {
    const iv = setInterval(() => { if (waitingSubmit && !submitting) void doSubmit(); else void flush(); }, 15000);
    return () => clearInterval(iv);
  }, [flush, doSubmit, waitingSubmit, submitting]);
  useEffect(() => {
    const on = () => { setOnline(true); toast.success("Koneksi pulih. Mengirim jawaban…"); if (waitingSubmit) void doSubmit(); else void flush(); };
    const off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, [flush, doSubmit, waitingSubmit]);

  // timer
  useEffect(() => {
    const iv = setInterval(() => {
      const r = deadline - (Date.now() + offset.current);
      setRemaining(r);
      if (r <= 0 && !finished.current) { clearInterval(iv); toast.info("Waktu habis. Jawaban dikirim otomatis."); void doSubmit(); }
    }, 1000);
    return () => clearInterval(iv);
  }, [deadline, doSubmit]);

  const handleViolation = useCallback(
    (type: ViolationType) => {
      if (finished.current) return;
      if (locked.current) {
        if (type === "page_exit") {
          void fetch("/api/public/exam-exit", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ type, version: exam.resume_version }),
            keepalive: true,
          }).catch(() => {});
          void fViolation({ data: { token, type, version: exam.resume_version } }).catch(() => {});
        }
        return;
      }
      locked.current = true;
      playExamAlarm();
      localStorage.setItem(exitLockKey(token), String(exam.resume_version));
      localStorage.setItem(allKey, JSON.stringify(answersRef.current));
      localStorage.setItem(
        bk,
        JSON.stringify(
          Object.fromEntries([...dirty.current].map((id) => [id, answersRef.current[id]])),
        ),
      );
      // Keepalive survives page close; the endpoint verifies the attempt token.
      void fetch("/api/public/exam-exit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ type, version: exam.resume_version }),
        keepalive: true,
      }).catch(() => {});
      void fViolation({ data: { token, type, version: exam.resume_version } }).catch(() => {});
      onViolationDetected(type, exam.resume_version);
    },
    [fViolation, token, onViolationDetected, exam.resume_version, allKey, bk],
  );

  useEffect(() => {
    localStorage.setItem(activeExamKey(token), String(exam.resume_version));
    return () => { if (finished.current) localStorage.removeItem(activeExamKey(token)); };
  }, [token, exam.resume_version]);

  useExamGuard(!finished.current && !retrying, handleViolation, exam.exam.require_fullscreen);

  const set = (value: Val) => { if (reviewing || waitingSubmit || !q || locked.current) return; dirty.current.add(q.id); setKkmBlocked(false); setAnswers((a) => ({ ...a, [q.id]: { value, flagged: a[q.id]?.flagged ?? false } })); };
  const toggleFlag = () => { if (reviewing || waitingSubmit || !q || locked.current) return; dirty.current.add(q.id); setKkmBlocked(false); setAnswers((a) => ({ ...a, [q.id]: { value: a[q.id]?.value ?? null, flagged: !a[q.id]?.flagged } })); };
  useEffect(() => {
    localStorage.setItem(bk, JSON.stringify(Object.fromEntries([...dirty.current].map((id) => [id, answers[id]]))));
    localStorage.setItem(allKey, JSON.stringify(answers));
    setPending(dirty.current.size);
  }, [answers, bk, allKey]);

  if (!q) return <Center><p>Soal tidak tersedia. Hubungi guru.</p></Center>;

  const isAnswered = (id: string) => { const v = answers[id]?.value; return v !== null && v !== undefined && v !== ""; };
  const formatReviewAnswer = (value: unknown) => {
    if (value == null || value === "") return "Belum dijawab";
    if (q.type === "pg" && typeof value === "number") {
      const optionIndex = q.options.findIndex((option) => option.i === value);
      const option = q.options[optionIndex];
      return option
        ? `${String.fromCharCode(65 + optionIndex)}. ${option.text || `Pilihan ${String.fromCharCode(65 + optionIndex)}`}`
        : "Pilihan tidak ditemukan";
    }
    if (q.type === "bs" && typeof value === "boolean") return value ? "Benar" : "Salah";
    if (Array.isArray(value)) return value.length ? value.join(" / ") : "Belum tersedia";
    return String(value);
  };
  const unanswered = exam.questions.filter((x) => !isAnswered(x.id)).length;
  const mm = Math.max(0, Math.floor(remaining / 60000));
  const ss = Math.max(0, Math.floor((remaining % 60000) / 1000));
  const low = remaining < 5 * 60000;

  return (
    <div className="exam-lock min-h-screen bg-background">
      <header className="sticky top-0 z-20 border-b bg-card">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0"><p className="truncate font-bold">{exam.exam.title}</p><SyncStatus online={online} syncing={syncing} pending={pending} savedAt={savedAt} /></div>
          <div className={`flex items-center gap-2 rounded-xl px-3 py-2 font-mono text-lg font-bold ${low ? "bg-destructive text-destructive-foreground" : "bg-secondary text-secondary-foreground"}`}><Clock className="h-4 w-4" />{String(mm).padStart(2, "0")}:{String(ss).padStart(2, "0")}</div>
        </div>
        {(!online || waitingSubmit) && (
          <div className="border-t border-warning bg-warning/15 px-4 py-2.5 text-sm">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
              <p className="flex items-start gap-2">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {waitingSubmit
                    ? <><b>Jawaban siap dikirim.</b> Menunggu koneksi internet — jangan tutup aplikasi dan jangan hapus data browser.</>
                    : <><b>Koneksi terputus.</b> Tetap kerjakan soal — jawabanmu disimpan di perangkat dan dikirim otomatis saat internet kembali.</>}
                </span>
              </p>
              <OfflineHelp compact />
            </div>
          </div>
        )}
        {remaining <= 0 && exam.exam.require_kkm && (
          <div className="border-t border-primary/20 bg-primary/5 px-4 py-2.5 text-sm text-primary">
            <p className="mx-auto max-w-6xl">
              Waktu ujian habis. Karena nilai belum mencapai KKM, lanjutkan mengerjakan; jawaban akan terkirim setelah nilai mencapai KKM.
            </p>
          </div>
        )}
        {kkmBlocked && !reviewing && (
          <div className="border-t border-destructive bg-destructive/10 px-4 py-3 text-sm">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
              <p className="flex items-start gap-2 text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  <b>Nilai belum mencapai KKM.</b> Periksa kembali jawabanmu, lalu coba kirim lagi. Nilai akan dicek saat mengirim.
                </span>
              </p>
            </div>
          </div>
        )}
      </header>
      <div className={reviewing ? "mx-auto max-w-6xl px-4 py-6" : "mx-auto grid max-w-6xl gap-6 px-4 py-6 lg:grid-cols-[1fr_280px]"}>
        <section className="rounded-2xl border bg-card p-5 md:p-8">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              {!reviewing && <Checkbox checked={selected.has(q.id)} onCheckedChange={() => toggleSelect(q.id)} aria-label={`Pilih soal ${idx + 1}`} />}
              <span className="text-sm font-semibold text-primary">Soal {idx + 1} dari {exam.questions.length}</span>
            </div>
            {!reviewing && <div className="flex items-center gap-2">
              <Button variant={answers[q.id]?.flagged ? "default" : "outline"} size="sm" onClick={toggleFlag}><Flag className="h-4 w-4" /> Ragu-ragu</Button>
            </div>}
          </div>
          <p className="whitespace-pre-wrap text-lg leading-relaxed">{q.prompt}</p>
          <QuestionMediaView media={q.media} label={`Media soal ${idx + 1}`} exam />
          <div className="mt-6 space-y-3">
            {q.type === "pg" && q.options.map((o, k) => {
              const sel = answers[q.id]?.value === o.i;
              return (
                <div key={o.i} className={`min-w-0 rounded-lg border p-4 ${sel ? "border-primary bg-accent" : "bg-card"}`}>
                  <Button variant="ghost" className="h-auto min-h-10 w-full justify-start whitespace-normal text-left" disabled={reviewing || waitingSubmit} onClick={() => set(o.i)} aria-label={`Pilih jawaban ${String.fromCharCode(65 + k)}`} aria-pressed={sel}>
                    <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold ${sel ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>{String.fromCharCode(65 + k)}</span>
                    <span className="min-w-0 break-words">{o.text || `Pilihan ${String.fromCharCode(65 + k)}`}</span>
                  </Button>
                  <QuestionMediaView media={o.media} label={`Media pilihan ${String.fromCharCode(65 + k)}`} exam />
                </div>
              );
            })}
            {q.type === "bs" && (
              <div className="grid grid-cols-2 gap-3">
                {[true, false].map((v) => (
                  <Button key={String(v)} size="lg" variant={answers[q.id]?.value === v ? "default" : "outline"} disabled={reviewing} onClick={() => set(v)}>{v ? "Benar" : "Salah"}</Button>
                ))}
              </div>
            )}
            {q.type === "isian" && <Input placeholder="Ketik jawaban…" maxLength={500} value={(answers[q.id]?.value as string) ?? ""} readOnly={reviewing} onChange={(e) => set(e.target.value)} />}
            {q.type === "uraian" && <Textarea rows={8} placeholder="Tulis jawaban uraian…" maxLength={5000} value={(answers[q.id]?.value as string) ?? ""} readOnly={reviewing} onChange={(e) => set(e.target.value)} />}
          </div>
          {reviewing && reviewResult && (
            <div className={`mt-6 rounded-lg p-4 text-sm font-semibold ${reviewResult.result === "correct" ? "bg-success/10 text-success" : reviewResult.result === "incorrect" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`} role="status">
              <p>
                {reviewResult.result === "correct" && "Jawabanmu benar."}
                {reviewResult.result === "incorrect" && "Jawabanmu belum tepat."}
                {reviewResult.result === "manual" && "Jawaban uraian akan diperiksa oleh guru."}
                {reviewResult.result === "unanswered" && "Soal ini belum dijawab."}
              </p>
              <p className="mt-2">Jawabanmu: {formatReviewAnswer(answers[q.id]?.value)}</p>
              <p>Kunci jawaban: {reviewResult.correctAnswer == null
                ? "Belum tersedia"
                : formatReviewAnswer(reviewResult.correctAnswer)}</p>
            </div>
          )}
          <div className="mt-8 flex justify-between gap-2">
            {!reviewing && <Button variant="outline" disabled={idx === 0} onClick={() => setIdx(idx - 1)}><ChevronLeft className="h-4 w-4" /> Sebelumnya</Button>}
            {reviewing
              ? reviewResult
                ? idx < exam.questions.length - 1
                  ? <Button className="ml-auto" onClick={() => { setIdx(idx + 1); setReviewResult(null); }}>Soal berikutnya <ChevronRight className="h-4 w-4" /></Button>
                  : <Button className="ml-auto" onClick={handleKerjakanUlang}>Kerjakan Ulang</Button>
                : <Button className="ml-auto" onClick={validateReviewAnswer} disabled={checkingAnswer}>{checkingAnswer ? "Memeriksa…" : "Validasi Jawaban"}</Button>
              : idx < exam.questions.length - 1
                ? <Button onClick={() => setIdx(idx + 1)}>Berikutnya <ChevronRight className="h-4 w-4" /></Button>
                : <Button onClick={() => setConfirmOpen(true)}><Send className="h-4 w-4" /> Kirim</Button>}
          </div>
        </section>
        {!reviewing && <aside className="h-fit rounded-2xl border bg-card p-4 lg:sticky lg:top-24">
          <p className="mb-3 text-sm font-semibold">Navigasi soal</p>
          <div className="grid grid-cols-6 gap-2 lg:grid-cols-5">
            {exam.questions.map((x, i) => {
              const fl = answers[x.id]?.flagged, an = isAnswered(x.id);
              return (
                <button key={x.id} onClick={() => setIdx(i)} className={`aspect-square rounded-lg text-sm font-bold ${i === idx ? "ring-2 ring-ring ring-offset-2" : ""} ${fl ? "bg-warning text-warning-foreground" : an ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>{i + 1}</button>
              );
            })}
          </div>
          <div className="mt-4 space-y-1 text-xs text-muted-foreground">
            <p><span className="mr-1 inline-block h-3 w-3 rounded bg-primary align-middle" />Dijawab</p>
            <p><span className="mr-1 inline-block h-3 w-3 rounded bg-warning align-middle" />Ragu-ragu</p>
            <p><span className="mr-1 inline-block h-3 w-3 rounded bg-muted align-middle" />Belum dijawab</p>
          </div>
        </aside>}
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {kkmResult ? (kkmResult.passed ? "Kirim Nilai" : "Nilai Belum Mencapai KKM") : "Kirim jawaban sekarang?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {kkmResult
                ? kkmResult.passed
                  ? `Nilai kamu ${kkmResult.score} telah mencapai KKM ${kkmResult.kkm}. Silakan kirim nilai.`
                  : `Nilai kamu ${kkmResult.score} masih di bawah KKM ${kkmResult.kkm}. Lanjutkan mengerjakan atau tinjau jawabanmu.`
                : unanswered > 0
                  ? `Masih ada ${unanswered} soal belum dijawab. `
                  : "Semua soal sudah dijawab. "}
              {exam.exam.require_kkm && !kkmResult ? `Pengumpulan hanya diperbolehkan jika nilai sudah mencapai KKM ${exam.exam.kkm}. Nilai akan dicek saat mengirim. ` : ""}
              Setelah dikirim, jawaban tidak dapat diubah.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {(!kkmResult || kkmResult.passed) && <AlertDialogCancel>Periksa lagi</AlertDialogCancel>}
            {kkmResult ? kkmResult.passed ? (
              <AlertDialogAction onClick={handleKirimNilai} disabled={submitting || checkingKKM}>{submitting || checkingKKM ? "Mengirim…" : "Kirim Nilai"}</AlertDialogAction>
            ) : (
              <>
                <AlertDialogCancel onClick={() => setKkmResult(null)}>Lanjutkan mengerjakan</AlertDialogCancel>
                <AlertDialogAction onClick={startReview}>Kunci Jawaban</AlertDialogAction>
              </>
            ) : (
              <AlertDialogAction onClick={doSubmit} disabled={submitting || checkingKKM}>{submitting || checkingKKM ? "Memeriksa nilai…" : "Ya, kirim"}</AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center bg-background px-4">{children}</div>;
}
function Fact({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="rounded-xl bg-muted p-3"><p className="text-xs text-muted-foreground">{k}</p><p className="font-bold">{v}</p></div>;
}
