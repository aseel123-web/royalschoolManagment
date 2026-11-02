import { previewTeacherRows, TEACHER_HEADERS, type ExistingTeacherKey, type TeacherImportPreview } from "@/lib/teacherExcelCore";

export { latinDigits, previewTeacherRows, TEACHER_HEADERS } from "@/lib/teacherExcelCore";
export type { ExistingTeacherKey, TeacherImport, TeacherImportPreview, TeacherShift } from "@/lib/teacherExcelCore";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_IMPORT_MS = 20_000;

type WorkerResult = { ok: true; headers: unknown[]; rows: unknown[][] } | { ok: false; error: string };

export async function parseTeacherWorkbook(file: File, existing: ExistingTeacherKey[]): Promise<TeacherImportPreview[]> {
  if (!/\.(xlsx|xls)$/i.test(file.name)) throw new Error("ارفع ملف Excel بصيغة .xlsx أو .xls فقط.");
  if (file.size === 0) throw new Error("الملف فارغ.");
  if (file.size > MAX_FILE_BYTES) throw new Error("حجم الملف يتجاوز الحد الآمن (10 ميغابايت).");
  if (typeof Worker === "undefined") throw new Error("متصفح المستخدم لا يدعم عزل قراءة Excel؛ استخدم متصفحًا حديثًا.");

  const bytes = await file.arrayBuffer();
  const worker = new Worker(new URL("./teacherExcel.worker.ts", import.meta.url), { type: "module" });
  const parsed = await new Promise<WorkerResult>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      worker.terminate();
      reject(new Error("استغرق تحليل الملف وقتًا طويلًا؛ قلّل عدد الصفوف أو احفظ الملف بصيغة XLSX ثم أعد المحاولة."));
    }, MAX_IMPORT_MS);
    const finish = (callback: () => void) => {
      window.clearTimeout(timer);
      worker.terminate();
      callback();
    };
    worker.onmessage = (event: MessageEvent<WorkerResult>) => finish(() => resolve(event.data));
    worker.onerror = () => finish(() => reject(new Error("تعذّرت قراءة ملف Excel. تأكد أن الملف سليم وغير محمي بكلمة مرور.")));
    worker.postMessage(bytes, [bytes]);
  });
  if (!parsed.ok) throw new Error(parsed.error);
  return previewTeacherRows(parsed.headers, parsed.rows, existing);
}

export async function downloadTeacherTemplate(): Promise<void> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Royal School";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("بيانات المعلمين", { views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }] });
  sheet.columns = TEACHER_HEADERS.map((header, index) => ({
    header,
    key: `c${index}`,
    width: [20, 20, 30, 24, 22, 14, 18, 20, 28][index],
  }));
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF172A4D" } };
  sheet.getColumn(1).numFmt = "@";
  sheet.getColumn(2).numFmt = "@";
  sheet.getColumn(8).numFmt = "@";
  const instructions = workbook.addWorksheet("تعليمات", { views: [{ rightToLeft: true }] });
  instructions.columns = [{ width: 36 }, { width: 95 }];
  instructions.addRow(["العنوان", "طريقة التعبئة"]);
  instructions.addRows([
    ["سجل المعلمين", "أدخل كل معلم في صف مستقل في ورقة «بيانات المعلمين»، ولا تغيّر أسماء الأعمدة."],
    ["الرقم الوظيفي ورقم الهوية", "يجب تعبئة أحد الرقمين على الأقل. اكتب الرقم كنص، ولا تضع صيغة Excel في الخلايا."],
    ["اسم المعلم", "الاسم الرباعي أو الاسم الرسمي الكامل مطلوب."],
    ["المسمى والتخصص", "كلاهما مطلوب، مثل: معلم / رياضيات."],
    ["الجنس", "استخدم إحدى القيم: ذكر، أنثى، غير محدد."],
    ["تاريخ الميلاد", "استخدم الصيغة الثابتة YYYY-MM-DD، مثال: 2000-05-23. يجب ألا يكون التاريخ مستقبليًا."],
    ["رقم الجوال", "أدخل رقمًا صالحًا من 7 إلى 15 رقمًا، ويمكن استخدام + والمسافات والأقواس والشرطة."],
    ["الفترة الدراسية", "أدخل الفترة الصباحية أو الفترة المسائية، أو اكتب الفترتين معًا إذا كان المعلم يعمل فيهما."],
    ["الاستيراد", "يعرض النظام معاينة ويستبعد المكرر والخاطئ. لا تُستبدل بيانات السجلات الموجودة."],
    ["الخصوصية", "لا تضف أعمدة أخرى أو بيانات مالية أو كلمات مرور إلى الملف."],
  ]);
  instructions.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  instructions.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF172A4D" } };
  instructions.eachRow(row => { row.alignment = { vertical: "middle", wrapText: true }; });
  instructions.getColumn(1).font = { bold: true };
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "نموذج-إدارة-المعلمين.xlsx";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
