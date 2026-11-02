import { MONTHS, studentBalance } from "@/lib/finance";

/* ===================== إعدادات الرسالة (عدّلها كما تريد) ===================== */
export const REMINDER_INTRO = "السلام عليكم ورحمة الله،";
export const REMINDER_CURRENCY = ""; // مثال: "شيكل" (اتركها فارغة لعدم ذكر العملة)
export const REMINDER_OUTRO = "نرجو التكرم بالتسديد، وإذا تم الدفع مسبقًا يرجى إرسال إثبات الدفع. شكرًا لتعاونكم 🌷";
/* ============================================================================ */

type FinRow = {
  name?: string;
  phone?: string | null;
  month?: number | string;
  due?: number | string;
  paid?: number | string;
  exm?: string | null;
  exa?: number | string | null;
  voided?: boolean;
};

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const EASTERN_INDIC = "۰۱۲۳۴۵۶۷۸۹";

/** يحوّل أي صيغة للجوال إلى الرقم المحلي بدون الصفر وبدون مقدمة الدولة (مثلاً 599123456). يرجع "" إذا الرقم غير صالح. */
export function localPhone(raw: unknown): string {
  let d = String(raw ?? "")
    .replace(/[٠-٩]/g, c => String(ARABIC_INDIC.indexOf(c)))
    .replace(/[۰-۹]/g, c => String(EASTERN_INDIC.indexOf(c)))
    .replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length >= 11 && (d.startsWith("972") || d.startsWith("970"))) d = d.slice(3);
  d = d.replace(/^0+/, "");
  return d.length >= 8 && d.length <= 10 ? d : "";
}

export function reminderMessage(student: string, monthName: string, remaining: number): string {
  const amount = String(Number(remaining.toFixed(2))) + (REMINDER_CURRENCY ? ` ${REMINDER_CURRENCY}` : "");
  return `${REMINDER_INTRO} ولي أمر الطالب/ة ${student}. نذكّركم بأن رسوم شهر ${monthName} لم تُسدَّد بالكامل، والمتبقي ${amount}. ${REMINDER_OUTRO}`;
}

export function whatsappLink(prefix: "972" | "970", local: string, message: string): string {
  return `https://wa.me/${prefix}${local}?text=${encodeURIComponent(message)}`;
}

export type OverdueRow = {
  student: string;
  rawPhone: string;
  monthName: string;
  status: string;
  remaining: number;
  link972: string;
  link970: string;
  note: string;
};

/** يختار الطلاب المتأخرين (المتبقي > 0 وغير معفى بالكامل) ويجهّز روابط واتساب لهم. */
export function buildOverdueRows(rows: FinRow[]): OverdueRow[] {
  const out: OverdueRow[] = [];
  for (const r of rows) {
    if (r.voided || r.exm === "full") continue;
    const b = studentBalance({ due: Number(r.due), paid: Number(r.paid), exm: (r.exm ?? "") as "" | "part" | "full", exa: Number(r.exa) });
    if (!(b.remaining > 0)) continue;
    const student = String(r.name ?? "").trim();
    const monthName = MONTHS.find(m => m.id === Number(r.month))?.name ?? "";
    const local = localPhone(r.phone);
    const msg = reminderMessage(student, monthName, b.remaining);
    out.push({
      student,
      rawPhone: String(r.phone ?? ""),
      monthName,
      status: b.status,
      remaining: b.remaining,
      link972: local ? whatsappLink("972", local, msg) : "",
      link970: local ? whatsappLink("970", local, msg) : "",
      note: local ? "" : "رقم الجوال ناقص أو غير صالح",
    });
  }
  return out.sort((a, b) => a.student.localeCompare(b.student, "ar"));
}

/** يصدّر ملف Excel بالمتأخرين فقط مع رابطين لواتساب (972 و970). */
export async function exportOverdueWhatsApp(year: string, month: number, rows: FinRow[]) {
  const list = buildOverdueRows(rows);
  if (!list.length) return { count: 0, invalid: 0 };
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("المتأخرون عن السداد");
  const headers = ["اسم الطالب/ة", "جوال ولي الأمر (كما في السجل)", "الشهر", "الحالة", "المتبقي", "إرسال واتساب (972)", "إرسال واتساب (970)", "ملاحظة"];
  const widths = [28, 24, 12, 16, 12, 20, 20, 30];
  sheet.columns = headers.map((header, i) => ({ header, key: `c${i}`, width: widths[i] }));
  sheet.getRow(1).font = { bold: true };
  list.forEach(item => {
    const row = sheet.addRow([item.student, item.rawPhone, item.monthName, item.status, item.remaining, "", "", item.note]);
    const link = { color: { argb: "FF0563C1" }, underline: true } as const;
    if (item.link972) { const c = row.getCell(6); c.value = { text: "إرسال (972)", hyperlink: item.link972 }; c.font = link; }
    if (item.link970) { const c = row.getCell(7); c.value = { text: "إرسال (970)", hyperlink: item.link970 }; c.font = link; }
    row.getCell(2).numFmt = "@";
  });
  sheet.views = [{ state: "frozen", ySplit: 1, rightToLeft: true }];
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `المتأخرون-عن-السداد-${year.replace("/", "-")}-${MONTHS.find(m => m.id === month)?.name ?? month}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
  return { count: list.length, invalid: list.filter(i => !i.link972).length };
}
