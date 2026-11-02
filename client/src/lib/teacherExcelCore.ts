export type TeacherShift = "الفترة الصباحية" | "الفترة المسائية";
export type TeacherImport = {
  full_name: string;
  employee_no: string;
  national_id: string;
  job_title: string;
  subject: string;
  gender: "ذكر" | "أنثى" | "غير محدد";
  birth_date: string;
  phone: string;
  shifts: TeacherShift[];
};
export type TeacherImportPreview = {
  row: number;
  data: TeacherImport | null;
  error: string;
  kind: "duplicate" | "invalid" | "";
};
export type ExistingTeacherKey = { employee_no?: string | null; national_id?: string | null };

export const TEACHER_HEADERS = [
  "الرقم الوظيفي",
  "رقم الهوية",
  "اسم المعلم",
  "المسمى الوظيفي",
  "التخصص",
  "الجنس",
  "تاريخ الميلاد",
  "رقم الجوال",
  "الفترة الدراسية",
] as const;

const HEADER_ALIASES: string[][] = [
  ["الرقم الوظيفي", "رقم الموظف", "الرقم الوظيفي للمعلم"],
  ["رقم الهوية", "الهوية", "رقم الهوية الوطنية"],
  ["اسم المعلم", "اسم المعلمة", "اسم المعلم/ة", "الاسم الكامل"],
  ["المسمى الوظيفي", "المسمى", "الوظيفة"],
  ["التخصص", "المادة", "التخصص/المادة"],
  ["الجنس", "النوع"],
  ["تاريخ الميلاد", "الميلاد", "تاريخ الولادة"],
  ["رقم الجوال", "رقم الهاتف", "الهاتف", "الجوال"],
  ["الفترة الدراسية", "الفترة", "الفترات"],
];

export function latinDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, digit => String("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹".indexOf(digit) % 10));
}

function cellText(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("text" in value) return String((value as { text?: unknown }).text ?? "").trim();
    if ("richText" in value) return (value as { richText: Array<{ text?: string }> }).richText.map(part => part.text ?? "").join("").trim();
    if ("result" in value) return String((value as { result?: unknown }).result ?? "").trim();
    return "";
  }
  return latinDigits(String(value)).trim();
}

function normalizedKey(value: string): string {
  return latinDigits(value).replace(/[\s\-–—]/g, "").trim().toLocaleLowerCase("en");
}

function parseGender(value: string): TeacherImport["gender"] | null {
  const normalized = value.trim().toLowerCase().replace(/[أإآ]/g, "ا");
  if (["ذكر", "male", "m"].includes(normalized)) return "ذكر";
  if (["انثى", "أنثى", "female", "f"].includes(normalized)) return "أنثى";
  if (["غير محدد", "غير محدده", "other", "unspecified"].includes(normalized)) return "غير محدد";
  return null;
}

function parseShifts(value: string): TeacherShift[] {
  const normalized = value.trim().toLowerCase().replace(/[أإآ]/g, "ا");
  const shifts: TeacherShift[] = [];
  if (normalized.includes("صباح") || normalized.includes("morning")) shifts.push("الفترة الصباحية");
  if (normalized.includes("مساء") || normalized.includes("مسائ") || normalized.includes("evening") || normalized.includes("الليلي")) shifts.push("الفترة المسائية");
  return [...new Set(shifts)];
}

function parseBirthDate(value: string): string | null {
  const text = latinDigits(value.trim());
  if (!text) return null;
  let year: number;
  let month: number;
  let day: number;
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (iso) [, year, month, day] = [iso[0], Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else {
    const dmy = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(text);
    if (!dmy) return null;
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
  }
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const utc = date.getTime();
  if (utc > today || utc < Date.UTC(now.getFullYear() - 120, now.getMonth(), now.getDate())) return null;
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
}

function normalizePhone(value: string): string | null {
  const normalized = latinDigits(value.trim());
  if (!normalized || !/^[+\d\s().-]+$/.test(normalized)) return null;
  const digits = normalized.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return normalized;
}

export function previewTeacherRows(
  headers: unknown[],
  sourceRows: unknown[][],
  existing: ExistingTeacherKey[],
): TeacherImportPreview[] {
  if (sourceRows.length > 500) throw new Error("الحد الأقصى للاستيراد 500 سجل في الملف الواحد.");
  const headerMap = new Map<string, number>();
  headers.forEach((header, index) => headerMap.set(cellText(header).replace(/\s+/g, " ").trim(), index));
  const columns = HEADER_ALIASES.map(aliases => aliases.map(alias => headerMap.get(alias)).find(index => index != null) ?? -1);
  const missing = HEADER_ALIASES.map((aliases, index) => columns[index] < 0 ? aliases[0] : null).filter(Boolean);
  if (missing.length) throw new Error(`أعمدة مطلوبة غير موجودة: ${missing.join("، ")}`);

  const existingEmployeeNos = new Set(existing.map(row => normalizedKey(String(row.employee_no ?? ""))).filter(Boolean));
  const existingNationalIds = new Set(existing.map(row => normalizedKey(String(row.national_id ?? ""))).filter(Boolean));
  const seenEmployeeNos = new Set<string>();
  const seenNationalIds = new Set<string>();
  const results: TeacherImportPreview[] = [];

  sourceRows.forEach((source, index) => {
    if (!source.some(value => cellText(value))) return;
    const values = columns.map(column => cellText(source[column]));
    const [employeeNoRaw, nationalIdRaw, fullNameRaw, jobTitleRaw, subjectRaw, genderRaw, birthDateRaw, phoneRaw, shiftRaw] = values;
    const employee_no = latinDigits(employeeNoRaw).trim();
    const national_id = latinDigits(nationalIdRaw).replace(/[\s\-–—]/g, "").trim();
    const full_name = fullNameRaw.trim().replace(/\s+/g, " ");
    const job_title = jobTitleRaw.trim();
    const subject = subjectRaw.trim();
    const gender = parseGender(genderRaw);
    const birth_date = parseBirthDate(birthDateRaw);
    const phone = normalizePhone(phoneRaw);
    const shifts = parseShifts(shiftRaw);
    let error = "";
    let kind: TeacherImportPreview["kind"] = "invalid";

    const nameParts = full_name.split(/\s+/).filter(Boolean).length;
    const nationalIdValid = !national_id || /^\d{5,20}$/.test(national_id);
    if (nameParts < 4 || !job_title || !subject || !gender || !birth_date || !phone || shifts.length === 0 || (!employee_no && !national_id) || !nationalIdValid) {
      error = "بيانات غير مكتملة أو غير صحيحة: أدخل الاسم الرباعي والمسمى والتخصص والجنس وتاريخ ميلاد صحيح وجوال صالح وفترة، ورقم هوية رقميًا (5–20 خانة) أو رقمًا وظيفيًا.";
    } else if ((employee_no && (existingEmployeeNos.has(normalizedKey(employee_no)) || seenEmployeeNos.has(normalizedKey(employee_no)))) ||
      (national_id && (existingNationalIds.has(normalizedKey(national_id)) || seenNationalIds.has(normalizedKey(national_id))))) {
      error = "مكرر حسب الرقم الوظيفي أو رقم الهوية؛ لم تُستبدل بيانات أي سجل موجود.";
      kind = "duplicate";
    }

    if (employee_no) seenEmployeeNos.add(normalizedKey(employee_no));
    if (national_id) seenNationalIds.add(normalizedKey(national_id));
    const data: TeacherImport | null = error ? null : {
      full_name,
      employee_no,
      national_id,
      job_title,
      subject,
      gender: gender!,
      birth_date: birth_date!,
      phone: phone!,
      shifts,
    };
    results.push({ row: index + 2, data, error, kind: error ? kind : "" });
  });
  return results;
}
