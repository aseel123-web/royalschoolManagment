import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type SchoolShift = "الفترة الصباحية" | "الفترة المسائية";
export const SCHOOL_SHIFTS: readonly SchoolShift[] = ["الفترة الصباحية", "الفترة المسائية"];
const STORAGE_KEY = "royal-school.selected-shift";

type PeriodContextValue = {
  shift: SchoolShift | null;
  setShift: (shift: SchoolShift | null) => void;
};
const PeriodContext = createContext<PeriodContextValue | null>(null);

function readSavedShift(): SchoolShift | null {
  if (typeof window === "undefined") return null;
  const value = window.sessionStorage.getItem(STORAGE_KEY);
  return SCHOOL_SHIFTS.includes(value as SchoolShift) ? value as SchoolShift : null;
}

export function SchoolPeriodProvider({ children }: { children: ReactNode }) {
  const [shift, setShiftState] = useState<SchoolShift | null>(readSavedShift);
  const setShift = (value: SchoolShift | null) => {
    setShiftState(value);
    if (typeof window !== "undefined") {
      if (value) window.sessionStorage.setItem(STORAGE_KEY, value);
      else window.sessionStorage.removeItem(STORAGE_KEY);
    }
  };
  useEffect(() => {
    const sync = () => setShiftState(readSavedShift());
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const value = useMemo(() => ({ shift, setShift }), [shift]);
  return <PeriodContext.Provider value={value}>{children}</PeriodContext.Provider>;
}

export function useSchoolPeriod(): PeriodContextValue {
  const context = useContext(PeriodContext);
  if (!context) throw new Error("useSchoolPeriod must be used inside SchoolPeriodProvider");
  return context;
}

export function shiftLabel(shift: SchoolShift | null): string {
  return shift ?? "كل الفترات";
}
