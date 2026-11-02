import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const migration = readFileSync(resolve(process.cwd(), "supabase/migrations/006_period_classes_safety.sql"), "utf8");

describe("period-aware class security migration", () => {
  it("keeps viewer read-only while allowing class and dashboard reads", () => {
    expect(migration).toContain("array['dashboard','students','staff','classes']");
    expect(migration).toContain("public.can_manage_school() and public.has_perm('classes')");
    expect(migration).toContain("create policy school_classes_select");
  });

  it("prevents class deletion from detaching or cascading related records", () => {
    expect(migration).toContain("foreign key (class_id) references public.school_classes(id) on delete restrict");
    expect(migration).toContain("foreign key (desired_class_id) references public.school_classes(id) on delete restrict");
    expect(migration).toContain("foreign key (from_class_id) references public.school_classes(id) on delete restrict");
    expect(migration).toContain("foreign key (to_class_id) references public.school_classes(id) on delete restrict");
    expect(migration).toContain("school_class_guard_relations before update of shift or delete");
  });

  it("audits class changes in the existing append-only audit log", () => {
    expect(migration).toContain("insert into public.audit_log(user_id, role, action, detail)");
    expect(migration).toContain("after insert or update or delete on public.school_classes");
    expect(migration).toContain("commit;");
  });

  it("does not drop or truncate any school table or data", () => {
    expect(migration).not.toMatch(/\b(drop|truncate)\s+(table|schema)\b/i);
    expect(migration).not.toMatch(/\bdelete\s+from\s+public\./i);
  });
});
