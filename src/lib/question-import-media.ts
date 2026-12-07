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
  raw_media_type: string;
  raw_media_url: string;
  options: string[];
  option_media: (QuestionMedia | null)[];
  raw_option_media: { media_type: string; media_url: string }[];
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
    prompt_media: mediaFromRef({
      media_type: clean(r["media_type"]),
      media_url: clean(r["media_url"]),
    }),
    options: [],
    option_media: [],
    answer: null,
    points: pts,
  };

  if (!prompt) return { ...out, error: "Soal kosong" };
  if (prompt.length > 5000) return { ...out, error: "Soal terlalu panjang" };
  if (!Number.isInteger(pts) || pts < 1 || pts > 100) return { ...out, error: "Poin harus 1–100" };

  const key = s(r["kunci"]);

  const rawMediaType = clean(r["media_type"]);
  const rawMediaUrl = clean(r["media_url"]);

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
      raw_option_media: rawTypes.slice(0, last + 1).map((t, i) => ({ media_type: t, media_url: rawUrls[i] })),
      raw_media_type: rawMediaType,
      raw_media_url: rawMediaUrl,
      answer: idx,
    };
  }

  if (type === "bs") {
    const k = key.toLowerCase();
    if (!["benar", "salah", "b", "s", "true", "false"].includes(k)) {
      return { ...out, error: "Kunci harus Benar/Salah" };
    }
    return { ...out, answer: ["benar", "b", "true"].includes(k), raw_media_type: rawMediaType, raw_media_url: rawMediaUrl };
  }

  if (type === "isian") {
    const keys = key.split(";").map((x) => x.trim()).filter(Boolean);
    if (!keys.length) return { ...out, error: "Kunci jawaban kosong" };
    return { ...out, answer: keys, raw_media_type: rawMediaType, raw_media_url: rawMediaUrl };
  }

  return { ...out, raw_media_type: rawMediaType, raw_media_url: rawMediaUrl };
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
        if (!ws) continue;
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