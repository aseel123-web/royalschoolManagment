import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { parseStudentWorkbook } from "./studentExcel";

async function fileWithRows(rows: unknown[][]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("الطلاب");
  rows.forEach(row => sheet.addRow(row));
  const buffer = await workbook.xlsx.writeBuffer();
  return new File([buffer as BlobPart], "students.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

describe("student directory import", () => {
  it("links known classes and marks duplicate or unknown-class rows invalid", async () => {
    const file = await fileWithRows([
      ["اسم الطالب", "رقم الهوية", "رقم جوال ولي الأمر", "الصف", "الشعبة", "ملاحظات"],
      ["طالب جديد", "00123", "0790000000", "الصف الأول", "أ", ""],
      ["طالب مكرر", "00099", "", "", "", ""],
      ["صف غير معرف", "00222", "", "صف خيالي", "ب", ""],
      ["تكرار داخل الملف", "00123", "", "", "", ""],
    ]);
    const rows = await parseStudentWorkbook(file, [{ id: "class-1", name: "الصف الأول", section: "أ", active: true }], [{ national_id: "00099" }]);
    expect(rows[0].data?.class_id).toBe("class-1");
    expect(rows.slice(1).every(row => row.data === null && row.error)).toBe(true);
  });
  it("rejects missing identity columns before processing rows", async () => {
    const file = await fileWithRows([["اسم الطالب"]]);
    await expect(parseStudentWorkbook(file, [], [])).rejects.toThrow("أعمدة مطلوبة غير موجودة");
  });
});
