import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { expenseTotals, isConcreteMonth, PARTIAL_25_STUDENT_EXEMPTION, PARTIAL_50_STUDENT_EXEMPTION, STANDARD_STUDENT_FEE, studentBalance } from "./finance";
import { parseFinanceWorkbook } from "./excel";

const headers = ["اسم الطالب", "رقم الهوية", "رقم جوال ولي الأمر", "المبلغ المستحق", "المبلغ المدفوع", "المبلغ المتبقي", "الإعفاء (نعم/لا)", "ملاحظات"];
async function workbookFile(rows: unknown[][]) {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("المالية الشهرية");
  worksheet.addRow(headers);
  rows.forEach(row => worksheet.addRow(row));
  const buffer = await workbook.xlsx.writeBuffer();
  return new File([buffer as BlobPart], "students.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

describe("financial calculations", () => {
  it("keeps exemptions separate from collected payments", () => {
    expect(studentBalance({ due: 100, paid: 40 })).toMatchObject({ dueAfterExemption: 100, paid: 40, remaining: 60, status: "مسدد جزئيًا" });
    expect(studentBalance({ due: STANDARD_STUDENT_FEE, paid: 0 })).toMatchObject({ exemptionAmount: 0, dueAfterExemption: 100, remaining: 100 });
    expect(studentBalance({ due: STANDARD_STUDENT_FEE, paid: 0, exm: "part", exa: PARTIAL_25_STUDENT_EXEMPTION })).toMatchObject({ exemptionAmount: 25, dueAfterExemption: 75, remaining: 75 });
    expect(studentBalance({ due: STANDARD_STUDENT_FEE, paid: 0, exm: "part", exa: PARTIAL_50_STUDENT_EXEMPTION })).toMatchObject({ exemptionAmount: 50, dueAfterExemption: 50, remaining: 50 });
    expect(studentBalance({ due: STANDARD_STUDENT_FEE, paid: 0, exm: "full" })).toMatchObject({ exemptionAmount: 100, dueAfterExemption: 0, paid: 0, remaining: 0, status: "معفى بالكامل" });
    expect(studentBalance({ due: 100, paid: 25, exm: "part", exa: 50 })).toMatchObject({ dueAfterExemption: 50, paid: 25, remaining: 25 });
    expect(studentBalance({ due: 100, paid: 0, exm: "", exa: 100 })).toMatchObject({ dueAfterExemption: 100, remaining: 100, status: "غير مسدد" });
  });
  it("allows only one explicit month as a new-record destination", () => {
    expect(isConcreteMonth(1)).toBe(true);
    expect(isConcreteMonth(12)).toBe(true);
    expect(isConcreteMonth(0)).toBe(false);
    expect(isConcreteMonth(13)).toBe(false);
    expect(isConcreteMonth(2.5)).toBe(false);
  });
  it("calculates expense obligations and paid cash separately and excludes void rows", () => {
    expect(expenseTotals([{ due: 100, pays: [{ a: 30 }, { a: 10 }] }, { due: 20, pays: [], voided: true }])).toEqual({ due: 100, paid: 40, remaining: 60 });
  });
});

describe("Excel finance import", () => {
  it("accepts valid rows, full exemption, and detects duplicates and wrong balances", async () => {
    const file = await workbookFile([
      ["ليان سالم", "00123", "0790000000", 100, 40, 60, "لا", ""],
      ["عمر رائد", "00200", "0790000001", 100, 0, 0, "نعم", "إعفاء كامل"],
      ["مكرر", "00123", "0790000002", 100, 0, 100, "لا", ""],
      ["خطأ حسابي", "00333", "0790000003", 100, 40, 10, "لا", ""],
      ["دفع على إعفاء", "00444", "0790000004", 100, 1, 0, "نعم", ""],
    ]);
    const rows = await parseFinanceWorkbook(file);
    expect(rows).toHaveLength(5);
    expect(rows[0].data?.nid).toBe("00123");
    expect(rows[1].data?.exm).toBe("full");
    expect(rows.slice(2).every(row => row.data === null && Boolean(row.error))).toBe(true);
  });
  it("accepts only the fixed 100/25/50/100 exemption schedule for new records", async () => {
    const file = await workbookFile([
      ["غير معفى", "00501", "0790000000", 100, 20, 80, "لا", ""],
      ["إعفاء جزئي 25", "00502", "0790000001", 100, 10, 65, "إعفاء جزئي (25%)", ""],
      ["إعفاء جزئي 50", "00506", "0790000005", 100, 10, 40, "إعفاء جزئي (50%)", ""],
      ["إعفاء كامل", "00503", "0790000002", 100, 0, 0, "إعفاء كامل (100%)", ""],
      ["رسوم غير ثابتة", "00504", "0790000003", 120, 0, 120, "لا", ""],
      ["نسبة جزئية غير ثابتة", "00505", "0790000004", 100, 10, 60, "إعفاء جزئي 40%", ""],
    ]);
    const rows = await parseFinanceWorkbook(file);
    expect(rows[0].data).toMatchObject({ due: 100, exm: "", exa: 0, remaining: 80 });
    expect(rows[1].data).toMatchObject({ due: 100, exm: "part", exa: 25, remaining: 65 });
    expect(rows[2].data).toMatchObject({ due: 100, exm: "part", exa: 50, remaining: 40 });
    expect(rows[3].data).toMatchObject({ due: 100, exm: "full", exa: 0, remaining: 0 });
    expect(rows[4].data).toBeNull();
    expect(rows[5].data).toBeNull();
  });
  it("rejects a workbook missing a required column", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("one").addRow(["اسم الطالب", "رقم الهوية"]);
    const buffer = await workbook.xlsx.writeBuffer();
    const file = new File([buffer as BlobPart], "bad.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    await expect(parseFinanceWorkbook(file)).rejects.toThrow("أعمدة مطلوبة غير موجودة");
  });
});
