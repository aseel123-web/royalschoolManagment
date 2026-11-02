import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { previewTeacherRows, TEACHER_HEADERS } from "./teacherExcelCore";
import { parseTeacherWorkbookBytes } from "./teacherExcelWorkbook";

const row = ["T-901", "1234567890", "ليلى محمود عبد الله يوسف", "معلمة", "لغة عربية", "أنثى", "1994-07-18", "+970 59 123 4567", "الفترة المسائية"];

describe("legacy XLS teacher-file support", () => {
  it("reads a binary .xls workbook and validates the teacher row", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([TEACHER_HEADERS, row]), "المعلمين");
    const binary = XLSX.write(workbook, { type: "array", bookType: "xls" });
    const result = parseTeacherWorkbookBytes(binary as ArrayBuffer);
    const preview = previewTeacherRows(result.headers, result.rows, []);
    expect(preview).toHaveLength(1);
    expect(preview[0].error).toBe("");
    expect(preview[0].data?.full_name).toBe("ليلى محمود عبد الله يوسف");
    expect(preview[0].data?.shifts).toEqual(["الفترة المسائية"]);
  });

  it("reads Excel serial birth dates as stable ISO values", () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([TEACHER_HEADERS, ["T-902", "1234567891", "سامي فؤاد حسن", "معلم", "علوم", "ذكر", 36526, "0591234567", "الفترة الصباحية"]]);
    sheet["H2"] = { t: "n", v: 36526, z: "yyyy-mm-dd" };
    XLSX.utils.book_append_sheet(workbook, sheet, "المعلمين");
    const binary = XLSX.write(workbook, { type: "array", bookType: "xls" });
    const result = parseTeacherWorkbookBytes(binary as ArrayBuffer);
    expect(result.rows[0][6]).toBe("2000-01-01");
  });
});
