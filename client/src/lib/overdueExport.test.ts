import { describe, expect, it } from "vitest";
import { buildOverdueRows, localPhone } from "./overdueExport";

describe("localPhone", () => {
  it("normalizes local, Arabic-digit, +972, and 00970 phone formats", () => {
    expect(localPhone("059 123-4567")).toBe("591234567");
    expect(localPhone("٠٥٩ ١٢٣ ٤٥٦٧")).toBe("591234567");
    expect(localPhone("+972 (59) 123 4567")).toBe("591234567");
    expect(localPhone("00970-59-123-4567")).toBe("591234567");
  });

  it("rejects incomplete phone numbers", () => {
    expect(localPhone("0591234")).toBe("");
    expect(localPhone(null)).toBe("");
  });
});

describe("buildOverdueRows", () => {
  it("keeps only positive balances and excludes fully exempted and voided records", () => {
    const rows = buildOverdueRows([
      { name: "أحمد", phone: "0591234567", month: 9, due: 100, paid: 40, exm: "part", exa: 10 },
      { name: "معفى", phone: "0591234567", month: 9, due: 100, paid: 0, exm: "full", exa: 0 },
      { name: "ملغى", phone: "0591234567", month: 9, due: 100, paid: 0, voided: true },
      { name: "مسدد", phone: "0591234567", month: 9, due: 100, paid: 100 },
      { name: "جوال ناقص", phone: "0591234", month: 9, due: 100, paid: 0 },
    ]);

    expect(rows.map(row => row.student)).toEqual(["أحمد", "جوال ناقص"]);
    expect(rows[0].remaining).toBe(50);
    expect(rows[0].link972).toMatch(/^https:\/\/wa\.me\/972591234567\?text=/);
    expect(rows[0].link970).toMatch(/^https:\/\/wa\.me\/970591234567\?text=/);
    expect(new URL(rows[0].link972).searchParams.get("text")).toContain("المتبقي 50");
    expect(rows[1].link972).toBe("");
    expect(rows[1].link970).toBe("");
    expect(rows[1].note).toBe("رقم الجوال ناقص أو غير صالح");
    expect(rows[0]).not.toHaveProperty("national_id");
  });
});
