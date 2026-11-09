import type { CellValue } from "exceljs";
import { PARTIAL_25_STUDENT_EXEMPTION, PARTIAL_50_STUDENT_EXEMPTION, STANDARD_STUDENT_FEE } from "./finance";

export type ImportedFinanceRow = { name: string; nid: string; phone: string; due: number; paid: number; remaining: number; exm: "" | "part" | "full"; exa: number; note: string; sourceRow: number };
export type PreviewRow = { data: ImportedFinanceRow | null; sourceRow: number; error: string };
const HEADERS = ["اسم الطالب", "رقم الهوية", "رقم جوال ولي الأمر", "المبلغ المستحق", "المبلغ المدفوع", "المبلغ المتبقي", "الإعفاء (نعم/لا)", "ملاحظات"];
const aliases: Record<string, string[]> = {
  name: ["اسم الطالب", "الاسم"], nid: ["رقم الهوية", "الهوية"], phone: ["رقم جوال ولي الأمر", "جوال ولي الأمر", "الجوال"],
  due: ["المبلغ المستحق", "المستحق"], paid: ["المبلغ المدفوع", "المدفوع"], remaining: ["المبلغ المتبقي", "المتبقي"],
  exempt: ["الإعفاء (نعم/لا)", "حالة الإعفاء", "الإعفاء", "هل الطالب معفى؟"], note: ["ملاحظات", "ملاحظة"],
};
function text(value: CellValue): string {
  if (value == null) return "";
  if (typeof value === "object") {
    if ("text" in value) return String(value.text ?? "");
    if ("richText" in value) return value.richText.map(part => part.text).join("");
    if ("result" in value) return String(value.result ?? "");
    return "";
  }
  return String(value).trim();
}
function numeric(value: string) {
  const normalized = value.replace(/[٬,]/g, "").replace("٫", ".").trim();
  return normalized === "" ? NaN : Number(normalized);
}
export async function parseFinanceWorkbook(file: File): Promise<PreviewRow[]> {
  const ExcelJS = (await import("exceljs")).default;
  if (!/\.(xlsx|xlsm)$/i.test(file.name)) throw new Error("ارفع ملف Excel بصيغة .xlsx أو .xlsm.");
  if (file.size > 10 * 1024 * 1024) throw new Error("حجم الملف يتجاوز الحد المسموح (10 ميغابايت).");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 1) throw new Error("الملف لا يحتوي على ورقة Excel.");
  const headers = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, column) => headers.set(text(cell.value).replace(/\s+/g, " ").trim(), column));
  const column = (key: string) => {
    for (const alias of aliases[key]) if (headers.has(alias)) return headers.get(alias)!;
    return -1;
  };
  const required = ["name", "nid", "phone", "due", "paid", "remaining", "exempt"];
  const missing = required.filter(key => column(key) < 0);
  if (missing.length) throw new Error(`أعمدة مطلوبة غير موجودة: ${missing.map(key => aliases[key][0]).join("، ")}`);
  if (sheet.rowCount < 2) throw new Error("الملف لا يحتوي على صفوف بيانات.");
  const seen = new Set<string>();
  const result: PreviewRow[] = [];
  for (let rowNum = 2; rowNum <= sheet.rowCount; rowNum++) {
    const row = sheet.getRow(rowNum);
    if (!row.hasValues) continue;
    const value = (key: string) => text(row.getCell(column(key)).value);
    const name = value("name").trim();
    const nid = value("nid").trim();
    const phone = value("phone").trim();
    const due = numeric(value("due"));
    const paid = numeric(value("paid"));
    const remaining = numeric(value("remaining"));
    const exemption = value("exempt").trim().toLowerCase().replace(/[()]/g, "").replace(/\s+/g, " ");
    const exemptionType = ["لا", "no", "غير معفى"].includes(exemption)
      ? "" as const
      : ["إعفاء جزئي 25%", "اعفاء جزئي 25%", "جزئي 25%", "25%"].includes(exemption)
        ? "part" as const
        : ["إعفاء جزئي 50%", "اعفاء جزئي 50%", "جزئي 50%", "50%", "part"].includes(exemption)
          ? "part" as const
          : ["نعم", "yes", "معفى", "معفى بالكامل", "إعفاء كامل", "إعفاء كامل 100%", "full"].includes(exemption)
            ? "full" as const
            : null;
    const exemptionAmount = exemptionType === "full" ? due
      : exemptionType === "part" && ["إعفاء جزئي 25%", "اعفاء جزئي 25%", "جزئي 25%", "25%"].includes(exemption) ? PARTIAL_25_STUDENT_EXEMPTION
      : exemptionType === "part" ? PARTIAL_50_STUDENT_EXEMPTION : 0;
    const note = column("note") < 0 ? "" : value("note");
    let error = "";
    if (!name || !nid) error = "اسم الطالب ورقم الهوية مطلوبان.";
    else if (seen.has(nid)) error = "رقم الهوية مكرر داخل الملف.";
    else if (exemptionType === null) error = "اختر: غير معفى، إعفاء جزئي 25% أو 50%، أو إعفاء كامل 100%.";
    else if ([due, paid, remaining].some(Number.isNaN) || [due, paid, remaining].some(amount => amount < 0)) error = "المبالغ يجب أن تكون أرقامًا غير سالبة.";
    else if (due !== STANDARD_STUDENT_FEE) error = `الرسوم الأساسية الثابتة لكل سجل جديد هي ${STANDARD_STUDENT_FEE}.`;
    else if (Math.abs((due - exemptionAmount - paid) - remaining) > 0.01) error = "المتبقي لا يطابق الرسوم بعد الإعفاء ناقص الدفعات.";
    else if (paid > due - exemptionAmount) error = "المدفوع أكبر من المستحق بعد الإعفاء.";
    if (nid) seen.add(nid);
    const data = error ? null : { name, nid, phone, due, paid, remaining, exm: exemptionType!, exa: exemptionType === "part" ? exemptionAmount : 0, note, sourceRow: rowNum };
    result.push({ data, sourceRow: rowNum, error });
  }
  return result;
}
export async function downloadFinanceTemplate() {
  const a = document.createElement("a"); a.href = "/templates/financial-students-template.xlsx"; a.download = "نموذج-المالية-الطلاب.xlsx"; a.click();
}
export async function exportRows(filename: string, sheetName: string, headers: string[], rows: unknown[][]) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  sheet.columns = headers.map((header, index) => ({ header, key: `c${index}`, width: Math.min(36, Math.max(16, header.length + 4)) }));
  rows.forEach(row => sheet.addRow(row));
  sheet.views = [{ state: "frozen", ySplit: 1, rightToLeft: true }];
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}
