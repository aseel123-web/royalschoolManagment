import type { CellValue } from "exceljs";

export type StudentImport = { full_name: string; national_id: string; guardian_phone: string; alternate_phone: string; class_id: string | null; status: "enrolled"; notes: string };
export type StudentImportPreview = { row: number; data: StudentImport | null; error: string };
type SchoolClass = { id: string; name: string; section?: string; shift?: string; active?: boolean };
type ExistingStudent = { national_id: string };
const fields = {
  full_name: ["اسم الطالب", "الاسم الكامل", "الاسم"],
  national_id: ["رقم الهوية", "الهوية"],
  guardian_phone: ["رقم جوال ولي الأمر", "جوال ولي الأمر", "الجوال"],
  alternate_phone: ["رقم جوال بديل", "الجوال البديل"],
  class_name: ["الصف", "اسم الصف"], section: ["الشعبة"], shift: ["الفترة", "الفترة الدراسية"], notes: ["ملاحظات", "ملاحظة"],
} as const;
function cellText(value: CellValue): string {
  if (value == null) return "";
  if (typeof value === "object") {
    if ("text" in value) return String(value.text ?? "");
    if ("richText" in value) return value.richText.map(part => part.text).join("");
    if ("result" in value) return String(value.result ?? "");
    return "";
  }
  return String(value).trim();
}
export async function parseStudentWorkbook(file: File, classes: SchoolClass[], existing: ExistingStudent[]): Promise<StudentImportPreview[]> {
  const ExcelJS = (await import("exceljs")).default;
  if (!/\.(xlsx|xlsm)$/i.test(file.name)) throw new Error("ارفع ملف Excel بصيغة .xlsx أو .xlsm.");
  if (file.size > 10 * 1024 * 1024) throw new Error("حجم الملف يتجاوز الحد المسموح (10 ميغابايت).");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 1) throw new Error("الملف لا يحتوي على ورقة Excel.");
  const headers = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, col) => headers.set(cellText(cell.value).replace(/\s+/g, " ").trim(), col));
  const col = (key: keyof typeof fields) => fields[key].map(alias => headers.get(alias)).find(index => index != null) ?? -1;
  const missing = (["full_name", "national_id"] as const).filter(key => col(key) < 0);
  if (missing.length) throw new Error(`أعمدة مطلوبة غير موجودة: ${missing.map(key => fields[key][0]).join("، ")}`);
  if (sheet.rowCount < 2) throw new Error("الملف لا يحتوي على صفوف بيانات.");
  if (sheet.rowCount > 1001) throw new Error("الحد الأقصى للاستيراد 1000 سجل في الملف الواحد.");
  const existingIds = new Set(existing.map(student => String(student.national_id ?? "").trim()).filter(Boolean));
  const seen = new Set<string>();
  const result: StudentImportPreview[] = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
    const row = sheet.getRow(rowNumber);
    if (!row.hasValues) continue;
    const value = (key: keyof typeof fields) => col(key) < 0 ? "" : cellText(row.getCell(col(key)).value).trim();
    const full_name = value("full_name");
    const national_id = value("national_id");
    const className = value("class_name");
    const section = value("section");
    const shift = value("shift");
    let error = "";
    if (!full_name || !national_id) error = "اسم الطالب ورقم الهوية مطلوبان.";
    else if (existingIds.has(national_id)) error = "رقم الهوية مسجل مسبقًا؛ لن يُنشأ ملف مكرر.";
    else if (seen.has(national_id)) error = "رقم الهوية مكرر داخل الملف.";
    const linkedClass = className ? classes.find(item => item.name === className && (!section || item.section === section) && (!shift || item.shift === shift) && item.active !== false) : undefined;
    if (!error && className && !linkedClass) error = "الصف أو الشعبة غير موجودين؛ أنشئهما أو صحح الاسم في الملف.";
    if (national_id) seen.add(national_id);
    const data: StudentImport | null = error ? null : {
      full_name, national_id, guardian_phone: value("guardian_phone"), alternate_phone: value("alternate_phone"),
      class_id: linkedClass?.id ?? null, status: "enrolled", notes: value("notes"),
    };
    result.push({ row: rowNumber, data, error });
  }
  return result;
}
export async function downloadStudentTemplate() {
  const a = document.createElement("a");
  a.href = "/templates/student-directory-template.xlsx";
  a.download = "نموذج-ملفات-الطلاب.xlsx";
  a.click();
}
