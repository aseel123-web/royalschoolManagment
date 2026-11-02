import { describe, expect, it } from "vitest";
import { latinDigits, previewTeacherRows, TEACHER_HEADERS } from "./teacherExcelCore";

const validRow = ["T-001", "١٢٣٤٥٦٧٨٩٠", "سارة محمد علي حسن", "معلمة", "رياضيات", "أنثى", "2000-05-23", "+970 59-123-4567", "الفترة الصباحية والفترة المسائية"];

describe("Teacher Excel validation", () => {
  it("uses the specified Arabic column order and normalizes Arabic/Persian digits", () => {
    expect(TEACHER_HEADERS).toEqual([
      "الرقم الوظيفي", "رقم الهوية", "اسم المعلم", "المسمى الوظيفي", "التخصص", "الجنس", "تاريخ الميلاد", "رقم الجوال", "الفترة الدراسية",
    ]);
    expect(latinDigits("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹")).toBe("01234567890123456789");
  });

  it("accepts a valid teacher once, preserves a single record and supports both shifts", () => {
    const rows = previewTeacherRows(TEACHER_HEADERS, [validRow], []);
    expect(rows).toHaveLength(1);
    expect(rows[0].error).toBe("");
    expect(rows[0].data).toMatchObject({
      full_name: "سارة محمد علي حسن",
      national_id: "1234567890",
      gender: "أنثى",
      birth_date: "2000-05-23",
      shifts: ["الفترة الصباحية", "الفترة المسائية"],
    });
  });

  it("marks existing and in-file duplicates by either identity value", () => {
    const duplicateInDatabase = previewTeacherRows(TEACHER_HEADERS, [validRow], [{ employee_no: "T-001" }]);
    expect(duplicateInDatabase[0]).toMatchObject({ data: null, kind: "duplicate" });

    const sameIdentityTwice = previewTeacherRows(TEACHER_HEADERS, [validRow, validRow.map(value => String(value).replace("T-001", "T-002"))], []);
    expect(sameIdentityTwice[0].data).not.toBeNull();
    expect(sameIdentityTwice[1]).toMatchObject({ data: null, kind: "duplicate" });
  });

  it("rejects missing identification, malformed dates, invalid phones, gender and shifts", () => {
    const missingIdentification = [...validRow]; missingIdentification[0] = ""; missingIdentification[1] = "";
    const nonQuadName = [...validRow]; nonQuadName[2] = "سارة علي حسن";
    const malformedNationalId = [...validRow]; malformedNationalId[1] = "12A4567890";
    const malformedDate = [...validRow]; malformedDate[6] = "31/02/2001";
    const invalidPhone = [...validRow]; invalidPhone[7] = "123";
    const invalidGender = [...validRow]; invalidGender[5] = "غير معروف";
    const invalidShift = [...validRow]; invalidShift[8] = "الدوام المرن";
    for (const row of [missingIdentification, nonQuadName, malformedNationalId, malformedDate, invalidPhone, invalidGender, invalidShift]) {
      expect(previewTeacherRows(TEACHER_HEADERS, [row], [])[0].data).toBeNull();
    }
  });

  it("requires every documented template column and bounds the record count", () => {
    expect(() => previewTeacherRows(TEACHER_HEADERS.slice(1), [validRow], [])).toThrow(/أعمدة مطلوبة/);
    expect(() => previewTeacherRows(TEACHER_HEADERS, Array.from({ length: 501 }, () => validRow), [])).toThrow(/500/);
  });
});
