export const MONTHS = [
  { id: 1, name: "يناير" }, { id: 2, name: "فبراير" }, { id: 3, name: "مارس" },
  { id: 4, name: "أبريل" }, { id: 5, name: "مايو" }, { id: 6, name: "يونيو" },
  { id: 7, name: "يوليو" }, { id: 8, name: "أغسطس" }, { id: 9, name: "سبتمبر" },
  { id: 10, name: "أكتوبر" }, { id: 11, name: "نوفمبر" }, { id: 12, name: "ديسمبر" },
] as const;
export const EXPENSE_CATEGORIES = [
  { id: "sal", name: "الرواتب الشهرية", icon: "briefcase" },
  { id: "hos", name: "مصاريف الضيافة", icon: "coffee" },
  { id: "mnt", name: "مصاريف الصيانة الشهرية", icon: "wrench" },
  { id: "rent", name: "إيجار الأرض الشهري", icon: "building" },
  { id: "pty", name: "المصروفات النثرية", icon: "receipt" },
  { id: "prn", name: "مصروفات المطبعة", icon: "printer" },
  { id: "net", name: "الإنترنت والاتصالات", icon: "wifi" },
] as const;
export type Exemption = "" | "part" | "full";
export const STANDARD_STUDENT_FEE = 100;
export const PARTIAL_25_STUDENT_EXEMPTION = 25;
export const PARTIAL_50_STUDENT_EXEMPTION = 50;
export const PARTIAL_STUDENT_EXEMPTION = PARTIAL_50_STUDENT_EXEMPTION;
export type StudentFinance = { due: number; paid: number; exm?: Exemption; exa?: number; voided?: boolean };
export function isConcreteMonth(month: number): boolean {
  return Number.isInteger(month) && month >= 1 && month <= 12;
}
export function studentBalance(row: StudentFinance) {
  const exemption = row.exm === "part" && Number.isFinite(row.exa) && (row.exa ?? 0) > 0 && (row.exa ?? 0) < row.due ? row.exa! : 0;
  const exemptionAmount = row.exm === "full" ? Math.max(row.due, 0) : exemption;
  const dueAfterExemption = Math.max(row.due - exemptionAmount, 0);
  const paid = row.paid ?? 0;
  const remaining = Math.max(dueAfterExemption - paid, 0);
  const status = row.exm === "full" ? "معفى بالكامل" : remaining <= 0 ? "مسدد بالكامل" : paid > 0 ? "مسدد جزئيًا" : "غير مسدد";
  return { exemptionAmount, dueAfterExemption, paid, remaining, status };
}
export function expenseTotals(rows: Array<{ due: number; pays?: Array<{ a: number }>; voided?: boolean }>) {
  const initial: { due: number; paid: number; remaining: number } = { due: 0, paid: 0, remaining: 0 };
  return rows.filter(row => !row.voided).reduce((totals, row) => {
    const paid = (row.pays ?? []).reduce((sum, payment) => sum + Number(payment.a || 0), 0);
    totals.due += Number(row.due || 0);
    totals.paid += paid;
    totals.remaining += Math.max(Number(row.due || 0) - paid, 0);
    return totals;
  }, initial);
}
export function formatMoney(value: number) {
  return new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(Number(value || 0));
}
