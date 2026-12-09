import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { ArrowLeft, Download, Trash2, ShieldCheck, Upload, Users, UserCheck } from "lucide-react";
import * as XLSX from "xlsx";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  parseQuestionCountImport,
  readAllRows,
  updateAllowedStudentIdsForQuestionCounts,
} from "@/lib/exam-rules";
import { fromLocalInput, toLocalInput, typeLabel } from "@/lib/labels";

export const Route = createFileRoute("/_authenticated/guru/ujian/$id")({ head: () => ({ meta: [{ title: "Pengaturan Ujian — SiapUjian" }, { name: "description", content: "Atur jumlah soal, pengacakan dan keamanan ujian." }, { property: "og:title", content: "Pengaturan Ujian — SiapUjian" }, { property: "og:description", content: "Atur jumlah soal, pengacakan dan keamanan ujian." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }), component: ExamEditor });

type Exam = Database["public"]["Tables"]["exams"]["Row"];

const schema = z
  .object({
    title: z.string().trim().min(3, "Judul minimal 3 karakter").max(150),
    subject: z.string().trim().max(80),
    code: z.string().trim().regex(/^[A-Z0-9]{4,12}$/, "Kode 4–12 huruf/angka kapital"),
    instructions: z.string().max(5000),
    duration_minutes: z.number().int().min(1, "Durasi minimal 1 menit").max(600),
    question_count: z.number().int().min(1, "Tetapkan jumlah soal per siswa"),
    kkm: z.number().int().min(0).max(100),
    require_kkm: z.boolean().default(false),
    max_violations: z.number().int().min(1).max(50),
    start_at: z.string(),
    end_at: z.string(),
    allowed_classes: z.array(z.string()).default([]),
    restrict_to_classes: z.boolean().default(false),
  })
  .refine((d) => new Date(d.end_at) > new Date(d.start_at), "Waktu selesai harus setelah waktu mulai");

function ExamEditor() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [e, setE] = useState<Exam | null>(null);
  const [saving, setSaving] = useState(false);
  const [soalFilter, setSoalFilter] = useState<string>("all");
  const [soalSubjectFilter, setSoalSubjectFilter] = useState<string>("");
  const [allowedClasses, setAllowedClasses] = useState<string[]>([]);
  const [allowedStudents, setAllowedStudents] = useState<string[]>([]);
  const [perStudentKkm, setPerStudentKkm] = useState<Record<string, number>>({});
  const [perStudentQuestionCount, setPerStudentQuestionCount] = useState<Record<string, number>>({});
  const [studentsToDelete, setStudentsToDelete] = useState<Set<string>>(new Set());
  const [deletedStudentIds, setDeletedStudentIds] = useState<Set<string>>(new Set());
  const [importingQuestionCounts, setImportingQuestionCounts] = useState(false);
  const questionCountFileInput = useRef<HTMLInputElement>(null);

  const { data } = useQuery({
    queryKey: ["exam", id],
    queryFn: async () => {
      const [ex, eq, qs] = await Promise.all([
        supabase.from("exams").select("*").eq("id", id).single(),
        readAllRows((from, to) => supabase.from("exam_questions").select("question_id").eq("exam_id", id).order("question_id").range(from, to)),
        readAllRows((from, to) => supabase.from("questions").select("id, type, prompt, subject, topic, points, media, option_media").order("created_at", { ascending: false }).order("id").range(from, to)),
      ]);
      if (ex.error) throw ex.error;
      return { exam: ex.data, selected: new Set((eq).map((r) => r.question_id)), questions: qs };
    },
  });
  const { data: studentsData } = useQuery({
    queryKey: ["students", "teacher"],
    queryFn: async () => {
      const { data, error } = await supabase.from("students").select("id, full_name, class_name").order("class_name").order("full_name");
      if (error) throw error;
      return data;
    },
  });
  const { data: examStudents } = useQuery({
    queryKey: ["exam_students", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("exam_students")
        .select("student_id, kkm, question_count")
        .eq("exam_id", id);
      if (error) throw error;
      return data ?? [];
    },
  });
  useEffect(() => { if (data) setE(data.exam); }, [data]);
  useEffect(() => {
    if (!e || !examStudents) return;
    setAllowedStudents(examStudents.filter((r) => r.question_count !== 0).map((r) => r.student_id));
    const kkmMap: Record<string, number> = {};
    const qCountMap: Record<string, number> = {};
    examStudents.forEach((r) => {
      kkmMap[r.student_id] = r.kkm ?? e.kkm ?? 75;
      qCountMap[r.student_id] = r.question_count ?? e.question_count ?? 1;
    });
    setPerStudentKkm(kkmMap);
    setPerStudentQuestionCount(qCountMap);
  }, [examStudents, e?.kkm, e?.question_count]);
  useEffect(() => { if (e?.allowed_classes) setAllowedClasses(e.allowed_classes); }, [e]);

  if (!e || !data) return <p className="text-muted-foreground">Memuat…</p>;
  const set = <K extends keyof Exam>(k: K, v: Exam[K]) => setE({ ...e, [k]: v });

  async function deleteStudent(studentId: string) {
    if (!confirm("Hapus siswa ini dari ujian?")) return;
    const { error } = await supabase
      .from("exam_students")
      .delete()
      .eq("exam_id", id)
      .eq("student_id", studentId);
    if (error) { toast.error(error.message); return; }
    setAllowedStudents(prev => prev.filter(s => s !== studentId));
    const { [studentId]: _, ...restKkm } = perStudentKkm;
    setPerStudentKkm(restKkm);
    const { [studentId]: _questionCount, ...restQuestionCount } = perStudentQuestionCount;
    setPerStudentQuestionCount(restQuestionCount);
    setStudentsToDelete(prev => { const next = new Set(prev); next.delete(studentId); return next; });
    setDeletedStudentIds(prev => { const next = new Set(prev); next.add(studentId); return next; });
    qc.invalidateQueries({ queryKey: ["exam_students", id] });
    toast.success("Siswa dihapus dari ujian");
  }

  async function bulkDelete() {
    if (studentsToDelete.size === 0) return;
    if (!confirm(`Hapus ${studentsToDelete.size} siswa yang dipilih dari ujian?`)) return;
    const ids = [...studentsToDelete];
    const { error } = await supabase
      .from("exam_students")
      .delete()
      .eq("exam_id", id)
      .in("student_id", ids);
    if (error) { toast.error(error.message); return; }
    setAllowedStudents(prev => prev.filter(s => !ids.includes(s)));
    let nextKkm = perStudentKkm;
    let nextQuestionCount = perStudentQuestionCount;
    ids.forEach(sid => { const { [sid]: _, ...rest } = nextKkm; nextKkm = rest; });
    ids.forEach(sid => { const { [sid]: _, ...rest } = nextQuestionCount; nextQuestionCount = rest; });
    setPerStudentKkm(nextKkm);
    setPerStudentQuestionCount(nextQuestionCount);
    setStudentsToDelete(new Set());
    qc.invalidateQueries({ queryKey: ["exam_students", id] });
    toast.success(`${ids.length} siswa dihapus dari ujian`);
  }

  async function save() {
    if (!e || !data) return;
    const p = schema.safeParse({ ...e, allowed_classes: allowedClasses, restrict_to_classes: allowedClasses.length > 0 });
    if (!p.success) { toast.error(p.error.issues[0]?.message); return; }
    if (p.data.question_count > data.selected.size) { toast.error("Pilih soal yang cukup di tab Soal sebelum menyimpan."); return; }
    setSaving(true);
    const { error } = await supabase.from("exams").update({
      ...p.data,
      allowed_classes: allowedClasses.length > 0 ? allowedClasses : null,
      shuffle_questions: e.shuffle_questions, shuffle_options: e.shuffle_options, show_results: e.show_results,
      is_active: e.is_active, require_fullscreen: e.require_fullscreen, violation_action: "suspend", max_violations: 1,
    }).eq("id", id);
    setSaving(false);
    if (error) { toast.error(error.message.includes("duplicate") ? "Kode ujian sudah dipakai" : error.message); return; }

    // Save exam_students
    await supabase.from("exam_students").delete().eq("exam_id", id);
    const zeroQuestionIds = Object.entries(perStudentQuestionCount)
      .filter(([, questionCount]) => questionCount === 0)
      .map(([studentId]) => studentId);
    const studentIdsToSave = [...new Set([
      ...allowedStudents.filter((studentId) => perStudentQuestionCount[studentId] !== 0),
      ...zeroQuestionIds,
    ])];
    if (studentIdsToSave.length > 0) {
      const rows = studentIdsToSave.map((student_id) => ({
        exam_id: id,
        student_id,
        kkm: perStudentKkm[student_id] ?? null,
        question_count: perStudentQuestionCount[student_id] ?? null,
      }));
      const { error: esError } = await supabase.from("exam_students").insert(rows);
      if (esError) { toast.error(esError.message); return; }
    }

    toast.success("Pengaturan disimpan");
    qc.invalidateQueries({ queryKey: ["exams"] });
  }

  function downloadQuestionCountTemplate() {
    const worksheet = XLSX.utils.aoa_to_sheet([
      ["Nama Lengkap", "Kelas", "Jumlah Soal"],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Jumlah Soal");
    XLSX.writeFile(workbook, "template-jumlah-soal.xlsx");
  }

  async function importQuestionCounts(file: File) {
    setImportingQuestionCounts(true);
    try {
      if (!data) throw new Error("Data ujian belum dimuat.");
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) throw new Error("File Excel kosong.");
      const worksheet = workbook.Sheets[firstSheetName];
      if (!worksheet) throw new Error("Sheet Excel tidak ditemukan.");
      const rows = XLSX.utils.sheet_to_json(worksheet, {
        header: 1,
        raw: true,
        defval: "",
      }) as unknown[][];
      const eligibleStudents = (studentsData ?? [])
        .filter((student) => allowedClasses.length === 0 || allowedClasses.includes(student.class_name || ""))
        .filter((student) => !deletedStudentIds.has(student.id));
      const result = parseQuestionCountImport(rows, eligibleStudents, data.selected.size);
      if (result.updates.length === 0) {
        if (result.errors.length > 0) throw new Error(result.errors.slice(0, 5).join("\n"));
        throw new Error("Tidak ada jumlah soal untuk diimpor.");
      }

      const studentIds = result.updates.map((update) => update.studentId);
      setPerStudentQuestionCount((current) => {
        const next = { ...current };
        result.updates.forEach(({ studentId, questionCount }) => {
          next[studentId] = questionCount;
        });
        return next;
      });
      setAllowedStudents((current) => updateAllowedStudentIdsForQuestionCounts(current, result.updates));
      toast.success(
        `${studentIds.length} pengaturan jumlah soal diimpor. Siswa dengan jumlah 0 tidak diikutkan dalam ujian.`,
      );
      if (result.errors.length > 0) toast.error(result.errors.slice(0, 5).join("\n"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal membaca file Excel.");
    } finally {
      setImportingQuestionCounts(false);
      if (questionCountFileInput.current) questionCountFileInput.current.value = "";
    }
  }

  async function toggleQ(qid: string, on: boolean) {
    if (!data) return;
    const { error } = on
      ? await supabase.from("exam_questions").insert({ exam_id: id, question_id: qid, position: data.selected.size })
      : await supabase.from("exam_questions").delete().eq("exam_id", id).eq("question_id", qid);
    if (error) { toast.error(error.message); return; }
    qc.invalidateQueries({ queryKey: ["exam", id] });
  }

  async function toggleSelectAll() {
    if (!data) return;
    const missing = data.questions.filter((q) => !data.selected.has(q.id));

    if (missing.length === 0) {
      // Deselect all
      const { error } = await supabase.from("exam_questions").delete().eq("exam_id", id);
      if (error) { toast.error(error.message); return; }
    } else {
      // Select all missing
      const startPos = data.selected.size;
      const rows = missing.map((q, i) => ({
        exam_id: id,
        question_id: q.id,
        position: startPos + i,
      }));
      const { error } = await supabase.from("exam_questions").insert(rows);
      if (error) { toast.error(error.message); return; }
    }
    qc.invalidateQueries({ queryKey: ["exam", id] });
  }

  async function remove() {
    if (!confirm("Hapus ujian ini beserta semua hasilnya?")) return;
    const { error } = await supabase.from("exams").delete().eq("id", id);
    if (error) { toast.error(error.message); return; }
    navigate({ to: "/guru/ujian" });
  }

  return (
    <div>
      <Link to="/guru/ujian" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary"><ArrowLeft className="h-4 w-4" /> Semua ujian</Link>
      <PageHeader title={e.title} desc={`Kode ujian: ${e.code}`} action={
        <div className="flex gap-2">
          <Button variant="outline" onClick={remove}><Trash2 className="h-4 w-4 text-destructive" /></Button>
          <Button onClick={save} disabled={saving}>{saving ? "Menyimpan…" : "Simpan"}</Button>
        </div>} />
      <Tabs defaultValue="umum">
        <TabsList><TabsTrigger value="umum">Umum</TabsTrigger><TabsTrigger value="soal">Soal ({data.selected.size})</TabsTrigger><TabsTrigger value="mode">Exam Mode</TabsTrigger><TabsTrigger value="peserta">Peserta</TabsTrigger></TabsList>

        <TabsContent value="umum" className="mt-4 grid gap-4 rounded-2xl border bg-card p-5 md:grid-cols-2">
          <F label="Judul"><Input value={e.title} maxLength={150} onChange={(x) => set("title", x.target.value)} /></F>
          <F label="Mata pelajaran"><Input value={e.subject} maxLength={80} onChange={(x) => set("subject", x.target.value)} /></F>
          <F label="Kode ujian"><Input className="font-mono uppercase tracking-widest" value={e.code} maxLength={12} onChange={(x) => set("code", x.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} /></F>
          <F label="Durasi (menit)"><Input type="number" min={1} value={e.duration_minutes} onChange={(x) => set("duration_minutes", Number(x.target.value))} /></F>
          <F label="Jadwal mulai"><Input type="datetime-local" value={toLocalInput(e.start_at)} onChange={(x) => x.target.value && set("start_at", fromLocalInput(x.target.value))} /></F>
          <F label="Jadwal selesai"><Input type="datetime-local" value={toLocalInput(e.end_at)} onChange={(x) => x.target.value && set("end_at", fromLocalInput(x.target.value))} /></F>
          <F label="Jumlah soal per siswa"><Input type="number" min={1} value={e.question_count ?? ""} onChange={(x) => set("question_count", x.target.value ? Number(x.target.value) : null)} /></F>
          <F label="KKM (0–100)"><Input type="number" min={0} max={100} value={e.kkm} onChange={(x) => set("kkm", Number(x.target.value))} /></F>
          <Toggle label="Blokir pengumpulan jika belum mencapai KKM" desc="Siswa hanya dapat mengirim jawaban jika nilai sudah mencapai atau melebihi KKM. Nilai soal uraian dihitung setelah penilaian guru." v={e.require_kkm} on={(v) => set("require_kkm", v)} />
          <div className="md:col-span-2"><F label="Instruksi untuk siswa"><Textarea rows={4} maxLength={5000} value={e.instructions} onChange={(x) => set("instructions", x.target.value)} /></F></div>
          <Toggle label="Ujian aktif" desc="Siswa dapat masuk dengan kode ini" v={e.is_active} on={(v) => set("is_active", v)} />
          <Toggle label="Izinkan siswa melihat nilai" desc="Nilai tampil setelah siswa mengirim" v={e.show_results} on={(v) => set("show_results", v)} />
          <Toggle label="Acak pilihan dan urutan soal per siswa" desc="Diambil sesuai jumlah soal; soal antar siswa dapat sama atau berbeda" v={e.shuffle_questions} on={(v) => set("shuffle_questions", v)} />
          <Toggle label="Acak opsi pilihan ganda" v={e.shuffle_options} on={(v) => set("shuffle_options", v)} />
        </TabsContent>

        <TabsContent value="soal" className="mt-4 space-y-2">
          {(() => {
            const allTypes = data.questions.map((q) => q.type);
            const uniqueTypes = [...new Set(allTypes)];
            const uniqueSubjects = [...new Set(data.questions.map((q) => q.subject).filter(Boolean))].sort();
            const filtered = data.questions.filter((q) =>
              (soalFilter === "all" || q.type === soalFilter) &&
              (!soalSubjectFilter || q.subject === soalSubjectFilter),
            );
            const selectedInFiltered = filtered.filter((q) => data.selected.has(q.id)).length;
            return (
              <>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <Button
                    size="sm"
                    variant={soalFilter === "all" ? "default" : "outline"}
                    onClick={() => setSoalFilter("all")}
                  >
                    Semua ({data.questions.length})
                  </Button>
                  {uniqueTypes.map((t) => (
                    <Button
                      key={t}
                      size="sm"
                      variant={soalFilter === t ? "default" : "outline"}
                      onClick={() => setSoalFilter(t)}
                    >
                      {typeLabel[t]} ({allTypes.filter((x) => x === t).length})
                    </Button>
                  ))}
                  {uniqueSubjects.map((s) => (
                    <Button
                      key={s}
                      size="sm"
                      variant={soalSubjectFilter === s ? "default" : "outline"}
                      onClick={() => setSoalSubjectFilter(s)}
                    >
                      {s}
                    </Button>
                  ))}
                  <Button
                    size="sm"
                    variant={soalSubjectFilter === "" ? "outline" : "default"}
                    onClick={() => setSoalSubjectFilter("")}
                  >
                    Semua mapel
                  </Button>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {filtered.length} ditampilkan
                  </span>
                </div>
                {filtered.length === 0 && <p className="text-sm text-muted-foreground">Tidak ada soal tipe ini.</p>}
                {filtered.length > 0 && (
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-sm text-muted-foreground">{selectedInFiltered} dari {filtered.length} terpilih</span>
                    <Button
                      size="sm"
                      variant={selectedInFiltered === filtered.length && filtered.length > 0 ? "default" : "outline"}
                      onClick={() => {
                        if (selectedInFiltered === filtered.length) {
                          filtered.forEach((q) => toggleQ(q.id, false));
                        } else {
                          filtered.forEach((q) => toggleQ(q.id, true));
                        }
                      }}
                    >
                      {selectedInFiltered === filtered.length && filtered.length > 0 ? "Pilih Tidak Semua" : "Pilih Semua"}
                    </Button>
                  </div>
                )}
                {filtered.map((q) => {
            const on = data.selected.has(q.id);
            return (
              <label key={q.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-3 ${on ? "border-primary" : ""}`}>
                <input type="checkbox" checked={on} onChange={(x) => toggleQ(q.id, x.target.checked)} className="mt-1 h-4 w-4 accent-primary" />
                <div className="min-w-0">
                  <div className="mb-1 flex gap-1.5"><Badge variant="secondary">{typeLabel[q.type]}</Badge>{q.subject && <Badge variant="outline">{q.subject}</Badge>}<Badge variant="outline">{q.points} poin</Badge></div>
                  <p className="line-clamp-2 text-sm">{q.prompt}</p>
                </div>
              </label>
            );
          })}
    </>
  );
})()}
        </TabsContent>

        <TabsContent value="mode" className="mt-4 space-y-4 rounded-2xl border bg-card p-5">
          <div className="flex items-start gap-3 rounded-xl bg-secondary p-4 text-sm text-secondary-foreground">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
            <p>Exam Mode memantau perpindahan tab, keluar layar penuh, dan meninggalkan jendela. Tidak menggunakan kamera/mikrofon. Browser tidak dapat mengunci perangkat 100% — untuk penguncian penuh gunakan perangkat kiosk/managed device.</p>
          </div>
          <Toggle label="Wajib layar penuh (fullscreen)" v={e.require_fullscreen} on={(v) => set("require_fullscreen", v)} />
          <p className="text-sm text-destructive">Keluar dari halaman, berpindah tab/jendela, menutup, atau memuat ulang ujian langsung menangguhkan pengerjaan. Hanya guru yang dapat mengizinkan kembali melalui halaman Hasil. Jawaban tidak dihapus dan timer tetap berjalan.</p>
        </TabsContent>

        <TabsContent value="peserta" className="mt-4 space-y-6">
          <div className="rounded-2xl border bg-card p-5">
            <h3 className="mb-4 font-semibold">Batasan Kelas</h3>
            <p className="mb-4 text-sm text-muted-foreground">Aktifkan untuk membatasi ujian hanya untuk kelas tertentu. Siswa dari kelas lain tidak bisa masuk meski tau kode ujian.</p>
            <div className="mb-4">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={allowedClasses.length > 0} onChange={() => {
                  if (allowedClasses.length > 0) {
                    setAllowedClasses([]);
                  } else {
                    const classes = [...new Set(studentsData?.map((s) => s.class_name).filter(Boolean))].sort();
                    setAllowedClasses(classes);
                  }
                }} className="h-4 w-4 accent-primary" />
                <span className="text-sm font-medium">Batasan kelas aktif</span>
              </label>
            </div>
            {allowedClasses.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {studentsData && [...new Set(studentsData.map((s) => s.class_name).filter(Boolean))].sort().map((cls) => (
                  <label key={cls} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm cursor-pointer hover:bg-accent">
                    <input type="checkbox" checked={allowedClasses.includes(cls)} onChange={(ev) => {
                      setAllowedClasses(ev.target.checked
                        ? [...allowedClasses, cls]
                        : allowedClasses.filter((c) => c !== cls)
                      );
                    }} className="h-4 w-4 accent-primary" />
                    <span>{cls}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border bg-card p-5">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-semibold">Siswa Khusus</h3>
              <span className="text-xs text-muted-foreground">{allowedStudents.length} siswa</span>
            </div>
            <p className="mb-4 text-sm text-muted-foreground">Tambahkan siswa individu yang boleh mengikuti ujian ini (meski tidak di kelas yang diizinkan).</p>
            <div className="mb-4 flex flex-wrap gap-2">
              <input
                ref={questionCountFileInput}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void importQuestionCounts(file);
                }}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={downloadQuestionCountTemplate}
              >
                <Download className="h-4 w-4" /> Template jumlah soal
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => questionCountFileInput.current?.click()}
                disabled={importingQuestionCounts}
              >
                <Upload className="h-4 w-4" />
                {importingQuestionCounts ? "Memproses..." : "Unggah jumlah soal"}
              </Button>
            </div>
            <p className="mb-4 text-xs text-muted-foreground">
              File harus berisi kolom Nama Lengkap, Kelas, dan Jumlah Soal. Siswa yang diimpor akan dicentang agar pengaturan per siswa tersimpan.
            </p>

            {/* Bulk delete controls */}
            {studentsToDelete.size > 0 && (
              <div className="mb-3 flex items-center gap-2 rounded-lg border border-destructive/50 bg-destructive/5 p-2">
                <input
                  type="checkbox"
                  checked={studentsToDelete.size > 0}
                  onChange={() => {
                    if (studentsToDelete.size === studentsData?.length) {
                      setStudentsToDelete(new Set());
                    } else {
                      setStudentsToDelete(new Set(studentsData?.map((s) => s.id) ?? []));
                    }
                  }}
                  className="h-4 w-4 accent-destructive"
                />
                <span className="text-sm text-destructive font-medium">{studentsToDelete.size} siswa dipilih untuk dihapus</span>
                <Button size="sm" variant="destructive" onClick={bulkDelete} disabled={studentsToDelete.size === 0}>
                  <Trash2 className="h-4 w-4" /> Hapus terpilih
                </Button>
              </div>
            )}

            <div className="max-h-96 overflow-y-auto">
              {studentsData
                ?.filter((s) => allowedClasses.length === 0 || allowedClasses.includes(s.class_name || ""))
                ?.filter((s) => !deletedStudentIds.has(s.id))
                .map((s) => {
                const studentKkm = perStudentKkm[s.id] ?? e.kkm ?? 75;
                const studentQCount = perStudentQuestionCount[s.id] ?? e.question_count ?? 1;
                const isSelectedForDelete = studentsToDelete.has(s.id);
                return (
                  <label key={s.id} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 hover:bg-muted/50">
                    <div>
                      <p className="font-medium">{s.full_name}</p>
                      <p className="text-xs text-muted-foreground">{s.class_name || "—"}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={studentQCount > 0 && allowedStudents.includes(s.id)}
                        disabled={studentQCount === 0}
                        onChange={(ev) => {
                          setAllowedStudents(ev.target.checked
                            ? [...allowedStudents, s.id]
                            : allowedStudents.filter((id) => id !== s.id));
                        }}
                        className="h-4 w-4 accent-primary"
                      />
                      <Label className="text-xs text-muted-foreground">KKM</Label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={studentKkm}
                        onChange={(x) => {
                          const v = Number(x.target.value);
                          if (!isNaN(v)) {
                            setPerStudentKkm({ ...perStudentKkm, [s.id]: v });
                          }
                        }}
                        className="w-20 h-8 text-xs"
                      />
                      <Label className="text-xs text-muted-foreground">Jumlah soal</Label>
                      <Input
                        type="number"
                        min={0}
                        value={studentQCount}
                        onChange={(x) => {
                          const raw = x.target.value;
                          const v = Number(raw);
                          if (raw !== "" && Number.isSafeInteger(v) && v >= 0) {
                            setPerStudentQuestionCount({ ...perStudentQuestionCount, [s.id]: v });
                            setAllowedStudents((current) =>
                              updateAllowedStudentIdsForQuestionCounts(current, [
                                { studentId: s.id, questionCount: v },
                              ]),
                            );
                          }
                        }}
                        className="w-20 h-8 text-xs"
                      />
                      {studentQCount === 0 && (
                        <span className="text-xs text-destructive">Tidak ikut ujian</span>
                      )}
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => deleteStudent(s.id)}
                        className="h-8 w-8 p-0"
                        aria-label={`Hapus ${s.full_name}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </label>
                );
              })}
              {(!studentsData || studentsData.length === 0) && <p className="text-sm text-muted-foreground">Belum ada data siswa. <a href="/guru/siswa" className="text-primary">Tambah siswa</a></p>}
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label>{label}</Label>{children}</div>;
}
function Toggle({ label, desc, v, on }: { label: string; desc?: string; v: boolean; on: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border p-3">
      <div><p className="text-sm font-medium">{label}</p>{desc && <p className="text-xs text-muted-foreground">{desc}</p>}</div>
      <Switch checked={v} onCheckedChange={on} />
    </div>
  );
}
