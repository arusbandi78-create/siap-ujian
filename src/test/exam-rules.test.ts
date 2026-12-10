import { describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  batches,
  canResumeAfterExit,
  filterStudentsForExam,
  parseQuestionCountImport,
  readAllRows,
  selectExamQuestions,
  selectRetryExamQuestions,
  shouldContinueForKkm,
  updateAllowedStudentIdsForQuestionCounts,
} from "@/lib/exam-rules";
import { useExamGuard } from "@/hooks/use-exam-guard";

describe("Exam rules", () => {
  const bank = Array.from({ length: 2500 }, (_, i) => `q${i}`);
  it("allows students to resume after leaving or backgrounding the app", () => {
    expect(canResumeAfterExit("page_exit")).toBe(true);
    expect(canResumeAfterExit("tab_hidden")).toBe(true);
    expect(canResumeAfterExit("exit_fullscreen")).toBe(false);
    expect(canResumeAfterExit(null)).toBe(false);
  });
  it("keeps a KKM-required attempt open past the deadline until it reaches KKM", () => {
    expect(shouldContinueForKkm(true, 71.79, 75)).toBe(true);
    expect(shouldContinueForKkm(true, 75, 75)).toBe(false);
    expect(shouldContinueForKkm(false, 71.79, 75)).toBe(false);
  });
  it("does not truncate the uploaded question bank", async () => {
    const rows = await readAllRows(async (from, to) => ({ data: bank.slice(from, to + 1), error: null }));
    expect(rows).toEqual(bank);
    expect(batches(bank).flat()).toEqual(bank);
  });
  it("limits each student to the teacher's requested number", () => {
    expect(selectExamQuestions(bank, 25, true, "student-a")).toHaveLength(25);
    expect(new Set(selectExamQuestions(bank, 25, true, "student-a")).size).toBe(25);
  });
  it("selects independently per student and retains the selection on resume", () => {
    const a = selectExamQuestions(bank, 25, true, "student-a");
    expect(a).toEqual(selectExamQuestions(bank, 25, true, "student-a"));
    expect(a).not.toEqual(selectExamQuestions(bank, 25, true, "student-b"));
  });
  it("selects a different stable question set for each retry version", () => {
    const first = selectExamQuestions(bank, 25, true, "attempt:0");
    const retry = selectExamQuestions(bank, 25, true, "attempt:1");
    expect(retry).toHaveLength(25);
    expect(retry).toEqual(selectExamQuestions(bank, 25, true, "attempt:1"));
    expect(retry).not.toEqual(first);
  });
  it("uses questions not seen in the previous attempt when the bank allows it", () => {
    const previous = bank.slice(0, 25);
    const retry = selectRetryExamQuestions(bank, 25, "attempt:1", previous);
    expect(retry).toHaveLength(25);
    expect(retry.some((id) => previous.includes(id))).toBe(false);
    expect(retry).toEqual(selectRetryExamQuestions(bank, 25, "attempt:1", previous));
  });
  it("still randomizes the retry order if the bank has no unseen questions", () => {
    const previous = bank.slice(0, 25);
    const retry = selectRetryExamQuestions(previous, 25, "attempt:1", previous);
    expect(retry).toHaveLength(25);
    expect(retry).not.toEqual(previous);
  });
  it("permits the same question set for students when randomization is off", () => {
    expect(selectExamQuestions(bank, 25, false, "a")).toEqual(selectExamQuestions(bank, 25, false, "b"));
  });
  it("requires an explicit count and sufficient selected questions", () => {
    expect(() => selectExamQuestions(bank, null, true, "a")).toThrow();
    expect(() => selectExamQuestions(["q1"], 2, true, "a")).toThrow();
  });
  it("filters the login list to allowed classes and explicitly assigned students", () => {
    const students = [
      { id: "xi", full_name: "Siswa XI", class_name: "XI DPIB" },
      { id: "x", full_name: "Siswa X", class_name: "X DPIB" },
      { id: "special", full_name: "Siswa Khusus", class_name: "X DPIB" },
    ];

    expect(
      filterStudentsForExam(students, true, ["XI DPIB"], new Set(["special"]), new Set(["xi"])),
    ).toEqual([students[2]]);
  });
  it("keeps all students when class restrictions are disabled", () => {
    const students = [
      { id: "xi", full_name: "Siswa XI", class_name: "XI DPIB" },
      { id: "x", full_name: "Siswa X", class_name: "X DPIB" },
    ];

    expect(filterStudentsForExam(students, false, null, new Set())).toEqual(students);
  });
  it("selects students with positive question overrides and excludes zero-question students", () => {
    expect(
      updateAllowedStudentIdsForQuestionCounts(["legacy", "student"], [
        { studentId: "new", questionCount: 3 },
        { studentId: "legacy", questionCount: 0 },
      ]),
    ).toEqual(["student", "new"]);
  });
  it("imports question counts by exact student name and class", () => {
    const result = parseQuestionCountImport(
      [
        ["Nama Lengkap", "Kelas", "Jumlah Soal"],
        ["Siswa XI", "XI DPIB", 0],
        ["Siswa XI", "XI DPIB", ""],
        ["Siswa X", "X DPIB", 15],
      ],
      [
        { id: "xi", full_name: "Siswa XI", class_name: "XI DPIB" },
      ],
      30,
    );

    expect(result).toEqual({
      updates: [{ studentId: "xi", questionCount: 0 }],
      errors: [
        "Baris 3: Jumlah Soal harus bilangan bulat antara 0 dan 30.",
        'Baris 4: Siswa "Siswa X" (X DPIB) tidak ditemukan atau tidak diizinkan untuk ujian ini.',
      ],
    });
  });
  it("rejects repeated students and counts above the available question total", () => {
    const result = parseQuestionCountImport(
      [
        ["Nama Lengkap", "Kelas", "Jumlah Soal"],
        ["Siswa XI", "XI DPIB", 31],
        ["Siswa XI", "XI DPIB", 20],
        ["Siswa XI", "XI DPIB", 10],
      ],
      [{ id: "xi", full_name: "Siswa XI", class_name: "XI DPIB" }],
      30,
    );

    expect(result.updates).toEqual([{ studentId: "xi", questionCount: 20 }]);
    expect(result.errors).toEqual([
      "Baris 2: Jumlah Soal harus bilangan bulat antara 0 dan 30.",
      'Baris 4: Siswa "Siswa XI" tercantum lebih dari sekali.',
    ]);
  });
  it("detects forced page exit", () => {
    const onExit = vi.fn();
    const hook = renderHook(() => useExamGuard(true, onExit, true));
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(onExit).toHaveBeenCalledWith("page_exit");
    hook.unmount();
  });
  it("does not coalesce a page exit with another violation", () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const onExit = vi.fn();
    const hook = renderHook(() => useExamGuard(true, onExit, true));

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(onExit.mock.calls.map(([type]) => type)).toEqual(["tab_hidden", "page_exit"]);
    hook.unmount();
    visibility.mockRestore();
  });
  it("detects switching away from the exam", async () => {
    const onExit = vi.fn();
    const hook = renderHook(() => useExamGuard(true, onExit, true));
    await act(async () => { window.dispatchEvent(new Event("blur")); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(onExit).toHaveBeenCalledWith("window_blur");
    hook.unmount();
  });
  it("ignores a queued blur after the guard is deactivated", async () => {
    const onExit = vi.fn();
    const hook = renderHook(({ active }) => useExamGuard(active, onExit, false), {
      initialProps: { active: true },
    });

    act(() => {
      window.dispatchEvent(new Event("blur"));
      hook.rerender({ active: false });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(onExit).not.toHaveBeenCalled();
    hook.unmount();
  });
  it("ignores transient window blur on touch devices but detects a hidden page", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 1 });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const onExit = vi.fn();
    const hook = renderHook(() => useExamGuard(true, onExit, false));

    await act(async () => { window.dispatchEvent(new Event("blur")); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(onExit).not.toHaveBeenCalled();

    visibility.mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(onExit).toHaveBeenCalledWith("tab_hidden");

    hook.unmount();
    delete (navigator as Navigator & { maxTouchPoints?: number }).maxTouchPoints;
    visibility.mockRestore();
  });
  it("permits focusing assigned YouTube media but still detects losing window focus", async () => {
    const frame = document.createElement("iframe");
    frame.dataset['examMedia'] = "youtube";
    document.body.append(frame);
    frame.focus();
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const onExit = vi.fn();
    const hook = renderHook(() => useExamGuard(true, onExit, false));
    await act(async () => { window.dispatchEvent(new Event("blur")); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(onExit).not.toHaveBeenCalled();
    focus.mockReturnValue(false);
    await act(async () => { window.dispatchEvent(new Event("blur")); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(onExit).toHaveBeenCalledWith("window_blur");
    hook.unmount(); frame.remove(); focus.mockRestore();
  });
});
