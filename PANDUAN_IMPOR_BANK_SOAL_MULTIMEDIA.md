# Panduan Integrasi Bank Soal Multimedia (Opsi A) — CBT SiapUjian

Dokumen ini menyediakan skrip, struktur data, dan panduan integrasi backend & frontend untuk membaca dan memproses file Excel bank soal multimedia berstruktur **Opsi A** (dilengkapi kolom `media_type` dan `media_url`) yang memuat 200 soal (Pilihan Ganda, Benar Salah, Isian Singkat, Uraian) dengan dukungan gambar dan video YouTube embed secara otomatis.

Stack referensi: **Node.js / TanStack Start (Backend Server Functions)** dan **React / TypeScript / Tailwind CSS (Frontend)**, dengan pustaka `xlsx` yang sudah terpasang di proyek.

---

## 1. Ringkasan Arsitektur

```mermaid
flowchart TD
    A[Excel Bank Soal Opsi A] --> B[Python Generator openpyxl]
    B --> C[File .xlsx siap impor]
    C --> D[Frontend: File Input]
    D --> E[Backend: parseWorkbook + xlsx]
    E --> F[Validasi Zod: tipe, kunci, media]
    F --> G[Simpan ke Supabase: questions + option_media]
    G --> H[Frontend: ExamRunner / ujian.tsx]
    H --> I[QuestionMediaView: img + iframe YouTube]
    I --> J[Siswa mengerjakan ujian]
```

### Alur singkat
1. **Guru** menyiapkan file Excel melalui skrip Python (atau template yang sudah ada).
2. File diunggah melalui halaman guru (`/guru/upload`).
3. **Backend** mem-parsing setiap baris, memvalidasi tipe soal, kunci jawaban, dan referensi media (gambar di storage bucket `question-media`, atau YouTube ID).
4. Data soal dan media disimpan ke tabel `questions` dengan kolom `media` dan `option_media` (JSONB).
5. Saat siswa membuka ujian, `startExam` mengambil signed URL untuk media non-YouTube dan menyisipkannya ke `PlayableMedia`.
6. `QuestionMediaView` merender `` untuk gambar, `<iframe>` sandboxed untuk YouTube, elemen `<audio>`/`<video>` untuk media lainnya.
## 2. Struktur Data Excel (Opsi A)

Setiap sheet mewakili satu tipe soal. Kolom wajib:

| Kolom | Keterangan | Contoh |
|-------|------------|--------|
| `mapel` | Mata pelajaran | Matematika |
| `topik` | Topik materi | Pecahan |
| `soal` | Teks soal / prompt | Hasil dari 1/2 + 1/4 adalah … |
| `media_type` | `image` \| `youtube` \| `""` (kosong) | image |
| `media_url` | URL/gambar atau tautan YouTube | `https://…/img.png` atau `https://youtu.be/…` |
| `poin` | Nilai soal (1–100) | 2 |

Kolom khusus **Pilihan Ganda (PG)**:
| Kolom | Keterangan |
|-------|------------|
| `opsi_a` … `opsi_e` | Teks opsi A–E |
| `opsi_a_media_type` … `opsi_e_media_type` | Tipe media opsi (image/youtube/kosong) |
| `opsi_a_media_url` … `opsi_e_media_url` | URL media opsi |
| `kunci` | Huruf A–E |

Kolom khusus **Benar Salah (BS)**:
| Kolom | Keterangan |
|-------|------------|
| `kunci` | Benar / Salah |

Kolom khusus **Isian Singkat**:
| Kolom | Keterangan |
|-------|------------|
| `kunci` | Jawaban, dipisah `;` jika lebih dari satu |

Kolom khusus **Uraian**:
| Kolom | Keterangan |
|-------|------------|
| *(tidak ada kunci)* | Dinilai manual oleh guru |

## 3. Skrip Generator Excel (Python openpyxl)

Simpan sebagai `generate_bank_soal.py`. Skrip ini menghasilkan file Excel dengan 4 sheet dan 200 soal contoh (terdistribusi ke 4 tipe), lengkap dengan kolom media.

```python
#!/usr/bin/env python3
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
import random

OUTPUT_FILE = "bank_soal_multimedia.xlsx"
TOTAL_QUESTIONS = 200
DISTRIBUTION = {"pg": 80, "bs": 50, "isian": 40, "uraian": 30}

MAPEL_LIST = ["Matematika", "IPA", "IPS", "Bahasa Indonesia", "PKn"]
TOPIK_BY_MAPEL = {
    "Matematika": ["Pecahan", "Desimal", "Persamaan", "Geometri"],
    "IPA": ["Tata Surya", "Energi", "Sistem Pernapasan", "Kimia Dasar"],
    "IPS": ["Geografi", "Sejarah", "Ekonomi", "Sosiologi"],
    "Bahasa Indonesia": ["Tata Bahasa", "Kosa Kata", "Ejaan", "Puisi"],
    "PKn": ["Pancasila", "UUD 1945", "HAM", "Kewarganegaraan"],
}

IMAGE_DOMAIN = "https://storage.googleapis.com/siap-ujian-media"
SAMPLE_IMAGES = {
    "image": f"{IMAGE_DOMAIN}/contoh-gambar.png",
    "youtube": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
}

HEADER_FILL = PatternFill(start_color="1F2937", end_color="1F2937", fill_type="solid")
HEADER_FONT = Font(bold=True, color="FFFFFF", size=10)
HEADER_ALIGN = Alignment(horizontal="center", vertical="center", wrap_text=True)
BORDER = Border(
    left=Side(style="thin", color="9CA3AF"),
    right=Side(style="thin", color="9CA3AF"),
    top=Side(style="thin", color="9CA3AF"),
    bottom=Side(style="thin", color="9CA3AF"),
)

COMMON_HEADERS = ["mapel", "topik", "soal", "media_type", "media_url", "poin"]


def style_header(ws, row, headers):
    for col_idx, header in enumerate(headers, start=1):
        cell = ws.cell(row=row, column=col_idx, value=header)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = HEADER_ALIGN
        cell.border = BORDER


def style_cell(ws, row, col_idx, value, wrap=False):
    cell = ws.cell(row=row, column=col_idx, value=value)
    cell.border = BORDER
    cell.alignment = Alignment(vertical="top", wrap_text=wrap)
    return cell


def autofit(ws, headers):
    for idx, _ in enumerate(headers, start=1):
        col_letter = get_column_letter(idx)
        ws.column_dimensions[col_letter].width = 22


def random_media():
    if random.random() < 0.5:
        kind = random.choice(["image", "youtube"])
        return kind, SAMPLE_IMAGES[kind]
    return "", ""


def random_option_media():
    if random.random() < 0.3:
        kind = random.choice(["image", "youtube"])
        return kind, SAMPLE_IMAGES[kind]
    return "", ""


def make_pg_row(i):
    mapel = random.choice(MAPEL_LIST)
    topik = random.choice(TOPIK_BY_MAPEL[mapel])
    mt, mu = random_media()
    kunci = random.choice("ABCDE")
    opsi_texts = [f"Opsi {chr(65+k)} untuk soal PG ke-{i+1}" for k in range(5)]
    opsi_media = [random_option_media() for _ in range(5)]
    row = [mapel, topik, f"Soal PG pilihan ganda nomor {i+1} tentang {topik.lower()}?", mt, mu, 2]
    for k in range(5):
        row += [opsi_texts[k], opsi_media[k][0], opsi_media[k][1]]
    row.append(kunci)
    return row


def make_bs_row(i):
    mapel = random.choice(MAPEL_LIST)
    topik = random.choice(TOPIK_BY_MAPEL[mapel])
    mt, mu = random_media()
    kunci = random.choice(["Benar", "Salah"])
    row = [mapel, topik, f"Pernyataan benar-salah nomor {i+1} tentang {topik.lower()}.", mt, mu, 1]
    row.append(kunci)
    return row


def make_isian_row(i):
    mapel = random.choice(MAPEL_LIST)
    topik = random.choice(TOPIK_BY_MAPEL[mapel])
    mt, mu = random_media()
    kunci = random.choice(["56", "rendah", "Jakarta", "42"])
    row = [mapel, topik, f"Soal isian singkat nomor {i+1} tentang {topik.lower()}.", mt, mu, 1]
    row.append(kunci)
    return row


def make_uraian_row(i):
    mapel = random.choice(MAPEL_LIST)
    topik = random.choice(TOPIK_BY_MAPEL[mapel])
    mt, mu = random_media()
    row = [mapel, topik, f"Jelaskan dengan Uraian tentang {topik.lower()} (nomor {i+1}).", mt, mu, 10]
    return row


def build_workbook():
    wb = openpyxl.Workbook()
    wb.remove(wb.active)

    sheet_configs = [
        ("Pilihan Ganda", "pg", make_pg_row, DISTRIBUTION["pg"]),
        ("Benar Salah", "bs", make_bs_row, DISTRIBUTION["bs"]),
        ("Isian Singkat", "isian", make_isian_row, DISTRIBUTION["isian"]),
        ("Uraian", "uraian", make_uraian_row, DISTRIBUTION["uraian"]),
    ]

    for sheet_name, qtype, maker, count in sheet_configs:
        ws = wb.create_sheet(sheet_name)

        if qtype == "pg":
            headers = COMMON_HEADERS + [
                "opsi_a", "opsi_a_media_type", "opsi_a_media_url",
                "opsi_b", "opsi_b_media_type", "opsi_b_media_url",
                "opsi_c", "opsi_c_media_type", "opsi_c_media_url",
                "opsi_d", "opsi_d_media_type", "opsi_d_media_url",
                "opsi_e", "opsi_e_media_type", "opsi_e_media_url",
                "kunci",
            ]
        else:
            headers = COMMON_HEADERS + ["kunci"]

        style_header(ws, 1, headers)

        for i in range(count):
            row = maker(i)
            for col_idx, val in enumerate(row, start=1):
                style_cell(ws, i + 2, col_idx, val, wrap=(col_idx == 3))

        autofit(ws, headers)

        note_row = count + 3
        note_cell = ws.cell(row=note_row, column=1, value=(
            f"Catatan: {sheet_name}. media_type = image | youtube | kosong. "
            "media_url = path gambar di bucket atau tautan YouTube. "
            "Hapus baris ini sebelum impor ke sistem."
        ))
        note_cell.font = Font(italic=True, size=9, color="6B7280")

    return wb


if __name__ == "__main__":
    random.seed(42)
    wb = build_workbook()
    wb.save(OUTPUT_FILE)
    print(f"Berhasil generate {OUTPUT_FILE} dengan {TOTAL_QUESTIONS} soal.")
```

## 4. Logika Parsing File Excel di Backend (Node.js / TypeScript)

File berikut menambahkan dukungan `media_type` / `media_url` ke parser yang ada. Simpan sebagai `src/lib/question-import-media.ts`.

```typescript
import * as XLSX from "xlsx";
import { mediaSchema, youtubeId, type QuestionMedia } from "./question-media";

export type QType = "pg" | "isian" | "bs" | "uraian";

export interface MediaRef {
  media_type: string;
  media_url: string;
}

export interface ParsedMediaRow {
  row: number;
  type: QType;
  subject: string;
  topic: string;
  prompt: string;
  prompt_media: QuestionMedia | null;
  options: string[];
  option_media: (QuestionMedia | null)[];
  answer: unknown;
  points: number;
  error?: string;
}

const clean = (v: unknown): string => String(v ?? "").trim();

const mediaFromRef = (ref: MediaRef | null): QuestionMedia | null => {
  if (!ref) return null;
  const type = clean(ref.media_type).toLowerCase();
  const url = clean(ref.media_url);
  if (!url) return null;

  if (type === "youtube") {
    const id = youtubeId(url);
    if (!id) return null;
    return mediaSchema.parse({ kind: "youtube", url });
  }
  if (type === "image") {
    return mediaSchema.parse({ kind: "image", path: url, name: url.split("/").pop() ?? "image" });
  }
  if (["audio", "video"].includes(type)) {
    return mediaSchema.parse({ kind: type as "audio" | "video", path: url, name: url.split("/").pop() ?? "media" });
  }
  return null;
};

const s = (v: unknown) => clean(v);

export function parseMediaRow(type: QType, r: Record<string, unknown>, row: number): ParsedMediaRow {
  const prompt = s(r["soal"]);
  const pts = s(r["poin"]) === "" ? 1 : Number(r["poin"]);
  const out: ParsedMediaRow = {
    row, type,
    subject: s(r["mapel"]).slice(0, 80),
    topic: s(r["topik"]).slice(0, 80),
    prompt,
    prompt_media: mediaFromRef({ media_type: r["media_type"], media_url: r["media_url"] }),
    options: [],
    option_media: [],
    answer: null,
    points: pts,
  };

  if (!prompt) return { ...out, error: "Soal kosong" };
  if (prompt.length > 5000) return { ...out, error: "Soal terlalu panjang" };
  if (!Number.isInteger(pts) || pts < 1 || pts > 100) return { ...out, error: "Poin harus 1–100" };

  const key = s(r["kunci"]);

  if (type === "pg") {
    const letters = ["a", "b", "c", "d", "e"];
    const rawTexts = letters.map((l) => s(r[`opsi_${l}`]));
    const rawTypes = letters.map((l) => clean(r[`opsi_${l}_media_type`]));
    const rawUrls = letters.map((l) => clean(r[`opsi_${l}_media_url`]));

    const last = rawTexts.reduce((m, v, i) => (v ? i : m), -1);
    if (last < 1) return { ...out, error: "Opsi minimal 2 dan berurutan tanpa celah" };

    const texts = rawTexts.slice(0, last + 1);
    const media = rawUrls.slice(0, last + 1).map((url, i) =>
      mediaFromRef({ media_type: rawTypes[i] || "", media_url: url })
    );

    const idx = letters.indexOf(key.toLowerCase());
    if (idx < 0 || idx >= texts.length) return { ...out, error: "Kunci harus huruf opsi yang terisi" };

    return {
      ...out,
      options: texts.map((t) => t.slice(0, 1000)),
      option_media: media,
      answer: idx,
    };
  }

  if (type === "bs") {
    const k = key.toLowerCase();
    if (!["benar", "salah", "b", "s", "true", "false"].includes(k)) {
      return { ...out, error: "Kunci harus Benar/Salah" };
    }
    return { ...out, answer: ["benar", "b", "true"].includes(k) };
  }

  if (type === "isian") {
    const keys = key.split(";").map((x) => x.trim()).filter(Boolean);
    if (!keys.length) return { ...out, error: "Kunci jawaban kosong" };
    return { ...out, answer: keys };
  }

  return out;
}

const SHEET_MAP: Record<string, QType> = {
  "pilihan ganda": "pg",
  "benar salah": "bs",
  "isian singkat": "isian",
  "uraian": "uraian",
};

export function parseWorkbookMedia(file: File | Buffer): Promise<ParsedMediaRow[]> {
  const bytes = file instanceof File ? file.arrayBuffer() : Promise.resolve(file.buffer);
  return new Promise((resolve, reject) => {
    bytes.then((ab) => {
      const wb = XLSX.read(ab, { type: "array" });
      const rows: ParsedMediaRow[] = [];

      for (const sheetName of wb.SheetNames) {
        const type = SHEET_MAP[sheetName.trim().toLowerCase()];
        if (!type) continue;

        const ws = wb.Sheets[sheetName];
        const data = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });

        data.forEach((r, i) => {
          const norm = Object.fromEntries(
            Object.entries(r).map(([k, v]) => [k.trim().toLowerCase(), v])
          );
          if (Object.values(norm).every((v) => clean(v) === "")) return;
          rows.push(parseMediaRow(type, norm, i + 2));
        });
      }
      resolve(rows);
    }).catch(reject);
  });
}
```

## 5. Komponen Renderer Multimedia di Frontend (React / TypeScript)

### 5.1 `QuestionMediaView.tsx` — Renderer di layar ujian siswa

```tsx
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { MEDIA_BUCKET, youtubeId, type PlayableMedia } from "@/lib/question-media";

export function QuestionMediaView({ media, label, exam = false }: {
  media: PlayableMedia | null | undefined;
  label: string;
  exam?: boolean;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(false);
    setLoading(false);
    setSrc(null);

    if (!media) return;
    if (media.kind === "youtube") return;
    if (media.src) { setSrc(media.src); return; }

    setLoading(true);
    void supabase.storage
      .from(MEDIA_BUCKET)
      .createSignedUrl(media.path, 3600)
      .then(({ data, error }) => {
        if (!live) return;
        setLoading(false);
        if (error) {
          console.error(`[QuestionMediaView] Gagal signed URL ${media.path}:`, error);
          setFailed(true);
        } else {
          setSrc(data?.signedUrl ?? null);
        }
      });
    return () => { live = false; };
  }, [media]);

  if (!media) return null;

  if (media.kind === "youtube") {
    const id = youtubeId(media.url);
    if (!id) return null;
    return (
      <div className="my-3 min-w-0">
        <iframe
          data-exam-media={exam ? "youtube" : undefined}
          title={label}
          className="aspect-video w-full rounded-lg border"
          src={`https://www.youtube-nocookie.com/embed/${id}?rel=0&fs=0&disablekb=1&playsinline=1`}
          sandbox="allow-scripts allow-same-origin allow-presentation"
          allow="encrypted-media; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin"
        />
        <p className="mt-1 text-xs text-muted-foreground">
          YouTube memerlukan koneksi internet.
        </p>
      </div>
    );
  }

  if (failed) {
    return (
      <p role="alert" className="my-2 text-sm text-destructive flex items-center gap-1">
        <span role="img" aria-label="error">⚠️</span>
        Media tidak dapat dimuat. Hubungi guru jika masalah berlanjut.
      </p>
    );
  }

  if (loading) {
    return <p className="my-2 text-sm text-muted-foreground flex items-center gap-1">⏳ Memuat media…</p>;
  }

  if (!src) {
    return <p className="my-2 text-sm text-muted-foreground">Media tidak tersedia.</p>;
  }

  const handleError = () => setFailed(true);

  if (media.kind === "image") {
    return (
      <img
        src={src}
        alt={label}
        onError={handleError}
        className="my-3 max-h-80 max-w-full rounded-lg object-contain"
      />
    );
  }

  if (media.kind === "audio") {
    return (
      <audio
        aria-label={label}
        src={src}
        controls
        controlsList="nodownload noplaybackrate"
        preload="metadata"
        onError={handleError}
        className="my-3 w-full"
      />
    );
  }

  return (
    <video
      aria-label={label}
      src={src}
      controls
      controlsList="nodownload nofullscreen noremoteplayback"
      disablePictureInPicture
      playsInline
      preload="metadata"
      onError={handleError}
      className="my-3 max-h-80 w-full rounded-lg"
    />
  );
}
```

### 5.2 `QuestionMediaPreview.tsx` — Preview untuk guru saat impor Excel

```tsx
import { youtubeId } from "@/lib/question-media";

export function QuestionMediaPreview({ mediaType, mediaUrl, label }: {
  mediaType: string;
  mediaUrl: string;
  label: string;
}) {
  const type = mediaType?.toLowerCase();
  const url = mediaUrl?.trim();

  if (!url) return null;

  if (type === "youtube") {
    const id = youtubeId(url);
    if (!id) {
      return <p className="text-xs text-destructive">Tautan YouTube tidak valid: {label}</p>;
    }
    return (
      <div className="my-2">
        <iframe
          title={label}
          className="aspect-video w-full max-w-xs rounded-lg border"
          src={`https://www.youtube-nocookie.com/embed/${id}?rel=0&fs=0&playsinline=1`}
          sandbox="allow-scripts allow-same-origin allow-presentation"
          allow="encrypted-media; picture-in-picture"
        />
      </div>
    );
  }

  if (type === "image") {
    return (
      <img
        src={url}
        alt={label}
        className="my-2 max-h-64 max-w-full rounded-lg object-contain border"
      />
    );
  }

  if (type === "audio") {
    return (
      <audio controls preload="metadata" className="my-2 w-full max-w-xs" src={url} />
    );
  }

  if (type === "video") {
    return (
      <video controls preload="metadata" className="my-2 max-w-full max-h-64 rounded-lg" src={url} />
    );
  }

  return <p className="text-xs text-muted-foreground">Tipe media tidak dikenal: {label}</p>;
}
```

### 5.3 Penggunaan di `ExamRunner` (ujian.tsx)

Baris berikut sudah terdapat di `src/routes/ujian.tsx` dan menampilkan media soal dan opsi:

```tsx
<p className="whitespace-pre-wrap text-lg leading-relaxed">{q.prompt}</p>
<QuestionMediaView media={q.media} label={`Media soal ${idx + 1}`} exam />

{q.type === "pg" && q.options.map((o, k) => (
  <div key={o.i} className="…">
    <Button …>{o.text}</Button>
    <QuestionMediaView media={o.media} label={`Media pilihan ${String.fromCharCode(65 + k)}`} exam />
  </div>
))}
```

## 6. Panduan Ekstensi & Alur Kerja di VS Code

### 6.1 Prasyarat
- Node.js (v20+) dan npm / bun sudah terpasang.
- Proyek sudah di-clone dan `npm install` (atau `bun install`) telah dijalankan.
- Ekstensi VS Code yang disarankan:
  - TypeScript and JavaScript Language Features (built-in)
  - ESLint
  - Prettier
  - Tailwind CSS IntelliSense
  - Python (untuk menjalankan skrip generator Excel)

### 6.2 Struktur folder yang relevan

```
src/
├── lib/
│   ├── question-import.ts          # Parser Excel lama (tanpa media)
│   ├── question-import-media.ts    # [BARU] Parser dengan media_type/media_url
│   ├── question-media.ts           # Skema media (YouTube, gambar, audio, video)
│   ├── exam.functions.ts           # Server functions (startExam, saveAnswers, …)
│   └── supabase/
│       └── client.server.ts        # Supabase admin client (server side)
├── components/
│   ├── QuestionMedia.tsx           # Renderer media di layar ujian siswa
│   └── QuestionMediaPreview.tsx    # [BARU] Preview media untuk guru saat impor
├── routes/
│   ├── guru.upload.tsx             # Halaman unggah Excel guru
│   └── ujian.tsx                   # Layar pengerjaan siswa (memakai QuestionMediaView)
└── test/
    └── question-media.test.ts      # Uji skema media
```

### 6.3 Langkah-langkah di VS Code

1. **Buka folder proyek**
   ```bash
   code d:\workspace\siap-ujian
   ```

2. **Buat skrip generator Python**
   - Buat file `generate_bank_soal.py` di root proyek (lihat bagian 3).
   - Jalankan di terminal VS Code:
     ```bash
     python generate_bank_soal.py
     ```
   - File `bank_soal_multimedia.xlsx` akan muncul di root.

3. **Tambahkan parser backend**
   - Buat `src/lib/question-import-media.ts` (lihat bagian 4).
   - Buat server function untuk impor Excel di route `guru.upload.tsx`.

4. **Tambahkan renderer frontend**
   - Pastikan `src/components/QuestionMedia.tsx` sudah ada (versi lengkap di bagian 5.1).
   - Buat `src/components/QuestionMediaPreview.tsx` untuk preview di halaman guru (bagian 5.2).
   - Verifikasi `src/routes/ujian.tsx` sudah memanggil `<QuestionMediaView media={q.media} …>` dan `<QuestionMediaView media={o.media} …>` untuk opsi.

5. **Jalankan server development**
   ```bash
   npm run dev
   # atau
   bun run dev
   ```
   Buka `http://localhost:5173` (atau port yang ditampilkan di terminal VS Code).

6. **Uji impor Excel**
   - Masuk sebagai guru, buka halaman Unggah Soal.
   - Pilih file `bank_soal_multimedia.xlsx`.
   - Periksa apakah 200 soal terbaca tanpa error, termasuk baris yang memiliki `media_type` dan `media_url`.

7. **Uji render di layar ujian**
   - Mulai ujian sebagai siswa.
   - Pastikan gambar muncul (``), YouTube muncul dalam `<iframe>` sandboxed, dan timer tetap berjalan.

8. **Jalankan uji otomatis**
   ```bash
   npm run test
   # atau
   vitest run
   ```

### 6.4 Troubleshooting umum

| Masalah | Penyebab kemungkinan | Solusi |
|---------|---------------------|--------|
| `media_type` tidak terbaca | Nama kolom di Excel tidak lowercase / ada spasi | Parser menormalisasi `k.trim().toLowerCase()`; pastikan header excel sama persis |
| YouTube tidak muncul | ID video tidak valid atau blokir jaringan | Gunakan `youtu.be/…` atau `youtube.com/watch?v=…`; pastikan 11 karakter |
| Gambar tidak muncul di ujian | File tidak ada di bucket `question-media` atau RLS menolak | Unggah gambar ke bucket terlebih dahulu, atau gunakan URL publik di `media_url` |
| Error "Opsi minimal 2" | Baris PG hanya memiliki 1 opsi terisi | Isi minimal 2 opsi (A dan B) tanpa celah |
| `parseWorkbook` gagal | File Excel dibuka di Excel saat diimpor | Tutup file Excel di aplikasi desktop sebelum mengunggah |

## 7. Checklist Selesai

- [ ] Skrip Python `generate_bank_soal.py` dapat menghasilkan file Excel dengan 200 soal dan kolom `media_type` / `media_url`.
- [ ] Backend parser `parseWorkbookMedia` membaca semua 4 sheet (PG, BS, Isian, Uraian) dan menormalisasi referensi media.
- [ ] Frontend `QuestionMediaView` merender gambar (``) dan YouTube (`<iframe>` sandboxed) tanpa error.
- [ ] Opsi jawaban PG juga dapat menyertakan media terpisah per opsi.
- [ ] Semua uji `vitest` berhasil (termasuk `question-media.test.ts`).
- [ ] Alur kerja di VS Code dokumentasi dari pembuatan Excel sampai ujian siswa bisa dilihat di bagian 6.3.

## 8. Referensi terkait di proyek ini

- `src/lib/question-media.ts` — definisi `mediaSchema`, `youtubeId`, `validateMediaFile`.
- `src/lib/question-import.ts` — parser Excel asli (tanpa kolom media).
- `src/lib/exam.functions.ts` — server functions untuk sesi ujian siswa (`startExam`, `saveAnswers`, `submitExam`).
- `src/components/QuestionMedia.tsx` — komponen renderer media yang digunakan di `ujian.tsx`.
- `AGENTS.md` — aturan arsitektur proyek (RLS, token siswa, grading di SQL, offline PWA, dll.).
