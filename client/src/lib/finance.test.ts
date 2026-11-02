import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { expenseTotals, isConcreteMonth, studentBalance } from "./finance";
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
    expect(studentBalance({ due: 100, paid: 0, exm: "full" })).toMatchObject({ dueAfterExemption: 0, paid: 0, remaining: 0, status: "معفى بالكامل" });
    expect(studentBalance({ due: 100, paid: 25, exm: "part", exa: 25 })).toMatchObject({ dueAfterExemption: 75, paid: 25, remaining: 50 });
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
  it("rejects a workbook missing a required column", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("one").addRow(["اسم الطالب", "رقم الهوية"]);
    const buffer = await workbook.xlsx.writeBuffer();
    const file = new File([buffer as BlobPart], "bad.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    await expect(parseFinanceWorkbook(file)).rejects.toThrow("أعمدة مطلوبة غير موجودة");
  });
});
