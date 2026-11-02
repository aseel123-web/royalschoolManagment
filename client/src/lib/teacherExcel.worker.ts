import { parseTeacherWorkbookBytes } from "@/lib/teacherExcelWorkbook";

type WorkerMessage = ArrayBuffer;
type WorkerReply = { ok: true; headers: unknown[]; rows: unknown[][] } | { ok: false; error: string };
const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null;
  postMessage: (message: WorkerReply) => void;
};

workerScope.onmessage = event => {
  try {
    const result = parseTeacherWorkbookBytes(event.data);
    workerScope.postMessage({ ok: true, ...result });
  } catch (error) {
    workerScope.postMessage({ ok: false, error: error instanceof Error ? error.message : "تعذّرت قراءة الملف." });
  }
};
