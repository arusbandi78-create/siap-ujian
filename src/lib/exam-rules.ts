export const BANK_PAGE_SIZE = 500;
export const ANSWER_BATCH_SIZE = 200;

export function filterStudentsForExam<T extends { id: string; class_name: string | null }>(
  students: T[],
  restrictToClasses: boolean,
  allowedClasses: string[] | null,
  individuallyAllowedIds: ReadonlySet<string>,
  excludedIds: ReadonlySet<string> = new Set(),
): T[] {
  const unrestricted = !restrictToClasses && allowedClasses === null;
  return students.filter(
    (student) =>
      !excludedIds.has(student.id) &&
      (unrestricted ||
        (restrictToClasses &&
          allowedClasses !== null &&
          allowedClasses.includes(student.class_name ?? "")) ||
        individuallyAllowedIds.has(student.id)),
  );
}

export function updateAllowedStudentIdsForQuestionCounts(
  studentIds: string[],
  updates: { studentId: string; questionCount: number }[],
): string[] {
  const next = new Set(studentIds);
  for (const { studentId, questionCount } of updates) {
    if (questionCount === 0) next.delete(studentId);
    else next.add(studentId);
  }
  return [...next];
}

export function parseQuestionCountImport(
  rows: unknown[][],
  students: { id: string; full_name: string; class_name: string | null }[],
  maxQuestions: number,
): { updates: { studentId: string; questionCount: number }[]; errors: string[] } {
  const normalize = (value: unknown) => String(value ?? "").trim().toLocaleLowerCase("id-ID");
  const headers = rows[0]?.map(normalize) ?? [];
  const nameIndex = headers.indexOf("nama lengkap");
  const classIndex = headers.indexOf("kelas");
  const countIndex = headers.indexOf("jumlah soal");
  if (nameIndex < 0 || classIndex < 0 || countIndex < 0) {
    throw new Error("Kolom wajib: Nama Lengkap, Kelas, dan Jumlah Soal.");
  }

  const studentByNameAndClass = new Map<string, typeof students>();
  for (const student of students) {
    const key = `${normalize(student.full_name)}\u0000${normalize(student.class_name)}`;
    studentByNameAndClass.set(key, [...(studentByNameAndClass.get(key) ?? []), student]);
  }

  const updates: { studentId: string; questionCount: number }[] = [];
  const errors: string[] = [];
  const importedIds = new Set<string>();
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    if (!row || row.every((cell) => normalize(cell) === "")) continue;

    const rowNumber = index + 1;
    const name = normalize(row[nameIndex]);
    const className = normalize(row[classIndex]);
    const rawQuestionCount = row[countIndex];
    const questionCount =
      rawQuestionCount == null || String(rawQuestionCount).trim() === ""
        ? Number.NaN
        : Number(rawQuestionCount);
    if (!name || !className) {
      errors.push(`Baris ${rowNumber}: Nama Lengkap dan Kelas wajib diisi.`);
      continue;
    }
    if (!Number.isSafeInteger(questionCount) || questionCount < 0 || questionCount > maxQuestions) {
      errors.push(`Baris ${rowNumber}: Jumlah Soal harus bilangan bulat antara 0 dan ${maxQuestions}.`);
      continue;
    }

    const matches = studentByNameAndClass.get(`${name}\u0000${className}`) ?? [];
    if (matches.length !== 1) {
      errors.push(
        matches.length === 0
          ? `Baris ${rowNumber}: Siswa "${String(row[nameIndex]).trim()}" (${String(row[classIndex]).trim()}) tidak ditemukan atau tidak diizinkan untuk ujian ini.`
          : `Baris ${rowNumber}: Nama dan kelas cocok dengan lebih dari satu siswa.`,
      );
      continue;
    }

    const student = matches[0];
    if (!student) continue;
    if (importedIds.has(student.id)) {
      errors.push(`Baris ${rowNumber}: Siswa "${student.full_name}" tercantum lebih dari sekali.`);
      continue;
    }
    importedIds.add(student.id);
    updates.push({ studentId: student.id, questionCount });
  }

  return { updates, errors };
}

export function seededShuffle<T>(arr: T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const rnd = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const x = a[i]; const y = a[j];
    if (x !== undefined && y !== undefined) { a[i] = y; a[j] = x; }
  }
  return a;
}

export function selectExamQuestions(ids: string[], count: number | null, shuffle: boolean, seed: string) {
  if (!count || !Number.isSafeInteger(count) || count < 1) throw new Error("Guru harus menetapkan jumlah soal per siswa.");
  if (count > ids.length) throw new Error("Jumlah soal dalam ujian belum mencukupi batas yang ditetapkan guru.");
  return (shuffle ? seededShuffle(ids, seed) : ids).slice(0, count);
}

export function selectRetryExamQuestions(ids: string[], count: number | null, seed: string, previousIds: string[]) {
  if (!count || !Number.isSafeInteger(count) || count < 1) throw new Error("Guru harus menetapkan jumlah soal per siswa.");
  if (count > ids.length) throw new Error("Jumlah soal dalam ujian belum mencukupi batas yang ditetapkan guru.");
  const previous = new Set(previousIds);
  const newQuestions = seededShuffle(ids.filter((id) => !previous.has(id)), `${seed}:new`);
  const previousQuestions = seededShuffle(ids.filter((id) => previous.has(id)), `${seed}:previous`);
  return [...newQuestions, ...previousQuestions].slice(0, count);
}

export async function readAllRows<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const result: T[] = [];
  for (let from = 0; ; from += BANK_PAGE_SIZE) {
    const { data, error } = await page(from, from + BANK_PAGE_SIZE - 1);
    if (error) throw error;
    result.push(...(data ?? []));
    if (!data || data.length < BANK_PAGE_SIZE) return result;
  }
}

export function canResumeAfterExit(type: string | null): boolean {
  return type === "page_exit" || type === "tab_hidden";
}

export function shouldContinueForKkm(requireKkm: boolean, score: number, kkm: number): boolean {
  return requireKkm && score < kkm;
}

export function batches<T>(rows: T[], size = ANSWER_BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}