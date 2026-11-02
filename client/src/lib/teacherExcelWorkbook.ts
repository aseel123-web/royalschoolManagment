import * as XLSX from "xlsx";

export type WorkbookRows = { headers: unknown[]; rows: unknown[][] };

function cellValue(cell: XLSX.CellObject | undefined, isBirthDate: boolean): unknown {
  if (!cell) return "";
  if (cell.f) throw new Error("يحتوي الملف على صيغ Excel؛ حوّل النتائج إلى قيم ثابتة قبل الاستيراد.");
  if (cell.t === "d" && cell.v instanceof Date) return cell.v.toISOString().slice(0, 10);
  if (isBirthDate && typeof cell.v === "number") {
    const parts = XLSX.SSF.parse_date_code(cell.v);
    if (!parts) return String(cell.v);
    return `${String(parts.y).padStart(4, "0")}-${String(parts.m).padStart(2, "0")}-${String(parts.d).padStart(2, "0")}`;
  }
  if (typeof cell.v === "number") return cell.w ?? String(cell.v);
  return cell.v ?? "";
}

export function parseTeacherWorkbookBytes(bytes: ArrayBuffer): WorkbookRows {
  const workbook = XLSX.read(new Uint8Array(bytes), { type: "array", cellDates: true, dense: false, bookVBA: false, WTF: true });
  const sheetName = workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet || !sheet["!ref"]) throw new Error("الملف لا يحتوي على ورقة Excel قابلة للقراءة.");
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  if (range.e.r < 1) throw new Error("الملف لا يحتوي على صفوف بيانات.");
  if (range.e.r > 500) throw new Error("الحد الأقصى للاستيراد 500 سجل في الملف الواحد.");
  if (range.e.c > 19) throw new Error("يحتوي الملف على أعمدة كثيرة غير متوقعة؛ استخدم قالب المعلمين.");
  const headers = Array.from({ length: range.e.c + 1 }, (_, col) => cellValue(sheet[XLSX.utils.encode_cell({ r: range.s.r, c: col })], false));
  const birthDateCol = headers.findIndex(header => ["تاريخ الميلاد", "الميلاد", "تاريخ الولادة"].includes(String(header ?? "").trim()));
  const rows: unknown[][] = [];
  for (let row = range.s.r + 1; row <= range.e.r; row++) {
    const values = Array.from({ length: range.e.c + 1 }, (_, col) => cellValue(sheet[XLSX.utils.encode_cell({ r: row, c: col })], col === birthDateCol));
    if (values.some(value => String(value ?? "").trim())) rows.push(values);
  }
  return { headers, rows };
}
