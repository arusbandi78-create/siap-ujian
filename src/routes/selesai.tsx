import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getResult, resetAttempt, submitExam } from "@/lib/exam.functions";
import { clearExamCache, retryExamKey, studentSession } from "@/lib/student-session";
import { fmtDate } from "@/lib/labels";
import { toast } from "sonner";
import { enterFullscreen, exitFullscreen } from "@/hooks/use-exam-guard";
import { prepareExamAlarm } from "@/lib/exam-alarm";

export const Route = createFileRoute("/selesai")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Ujian Selesai — SiapUjian" },
      { name: "description", content: "Jawaban ujian telah terkirim." },
      { property: "og:title", content: "Ujian Selesai — SiapUjian" },
      { property: "og:description", content: "Jawaban ujian telah terkirim." },
      { name: "robots", content: "noindex" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Selesai,
});

function Selesai() {
  const fRes = useServerFn(getResult);
  const fReset = useServerFn(resetAttempt);
  const fSubmit = useServerFn(submitExam);
  const navigate = useNavigate();
  const [r, setR] = useState<Awaited<ReturnType<typeof getResult>> | null>(null);
  useEffect(() => {
    const t = studentSession.get();
    if (t)
      fRes({ data: { token: t } })
        .then((result) => {
          if (result.status === "in_progress" || result.status === "suspended") {
            navigate({ to: "/ujian" });
            return;
          }
          setR(result);
        })
        .catch(() => setR(null));
  }, [fRes, navigate]);

  const handleKerjakanUlang = useCallback(async () => {
    const token = studentSession.get();
    if (!token) {
      toast.error("Sesi ujian tidak ditemukan. Silakan login kembali.");
      return;
    }
    let enteredFullscreen = false;
    try {
      if (r?.require_fullscreen && !document.fullscreenElement) {
        enteredFullscreen = await enterFullscreen();
        if (!enteredFullscreen) {
          toast.error("Layar penuh wajib untuk mengulang ujian. Coba lagi atau hubungi guru.");
          return;
        }
      }
      prepareExamAlarm();
      await fReset({ data: { token } });
      clearExamCache(token);
      localStorage.setItem(retryExamKey(token), "1");
      navigate({ to: "/ujian" });
    } catch (e) {
      if (enteredFullscreen) await exitFullscreen();
      toast.error((e as Error).message);
    }
  }, [fReset, navigate, r]);

  const handleKirimNilai = useCallback(async () => {
    try {
      await fSubmit({ data: { token: studentSession.get() ?? "" } });
      studentSession.clear();
      navigate({ to: "/" });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [fSubmit, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md rounded-2xl border bg-card p-8 text-center shadow-soft">
        <CheckCircle2 className="mx-auto h-16 w-16 text-success" />
        <h1 className="mt-4 text-2xl font-extrabold">Ujian Selesai</h1>
        <p className="mt-2 text-muted-foreground">
          Terima kasih{r ? `, ${r.student}` : ""}. Jawabanmu telah terkirim dengan aman.
        </p>
        {r && (
          <p className="mt-1 text-sm text-muted-foreground">
            {r.title} · {fmtDate(r.submitted_at)}
          </p>
        )}
        {r?.visible ? (
          <div className="mt-6 rounded-xl bg-secondary p-5">
            <p className="text-sm text-secondary-foreground">Nilai kamu</p>
            <p className="text-5xl font-extrabold text-primary">{r.score}</p>
            <p
              className={`mt-1 text-sm font-semibold ${r.passed ? "text-success" : "text-destructive"}`}
            >
              {r.passed ? "Tuntas" : "Belum tuntas"} (KKM {r.kkm})
            </p>
          </div>
        ) : (
          <p className="mt-6 rounded-xl bg-muted p-4 text-sm text-muted-foreground">
            Nilai akan diumumkan oleh guru.
          </p>
        )}
        {r?.visible && r.require_kkm ? (
          r.passed ? (
            <Button className="mt-6 w-full" variant="outline" onClick={handleKirimNilai}>
              Kirim Nilai
            </Button>
          ) : (
            <div className="mt-6 space-y-3">
              <Button className="w-full" onClick={handleKerjakanUlang}>
                Kerjakan Ulang
              </Button>
              <Button asChild className="w-full" variant="outline">
                <Link to="/" onClick={() => studentSession.clear()}>
                  Keluar
                </Link>
              </Button>
            </div>
          )
        ) : (
          <Button asChild className="mt-6 w-full" variant="outline">
            <Link to="/" onClick={() => studentSession.clear()}>
              Keluar
            </Link>
          </Button>
        )}
      </div>
    </div>
  );
}
