import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(new URL("./migrations/008_teacher_management.sql", import.meta.url), "utf8");
const rollback = readFileSync(new URL("./rollback/008_teacher_management_rollback.sql", import.meta.url), "utf8");
const sql = migration.replace(/--[^\n]*/g, "").toLowerCase();

describe("teacher management migration security", () => {
  it("adds teacher fields and shift links without rewriting existing employee rows", () => {
    expect(sql).toContain("add column if not exists gender text");
    expect(sql).toContain("add column if not exists birth_date date");
    expect(sql).toContain("create table if not exists public.employee_shifts");
    expect(sql).toContain("primary key (employee_id, shift)");
    expect(sql).not.toMatch(/\bdrop\s+(table|column)\b/);
    expect(sql).not.toContain("disable row level security");
  });

  it("normalizes Arabic/Persian digits and rejects legacy duplicates before creating unique indexes", () => {
    expect(sql).toContain("public.teacher_unique_key");
    expect(sql).toContain("employees_national_id_normalized_uq");
    expect(sql).toContain("employees_employee_no_normalized_uq");
    expect(sql).toContain("having count(*) > 1");
    expect(sql).toContain("p_national_id !~ '^[0-9]{5,20}$'");
  });

  it("keeps shift relationships inaccessible directly and makes no new table grants", () => {
    expect(sql).toContain("alter table public.employee_shifts enable row level security");
    expect(sql).toContain("revoke all on public.employee_shifts from public, anon, authenticated");
    expect(sql).not.toMatch(/grant\s+[^;]*\bon\s+public\.employees\b/);
    expect(sql).not.toMatch(/grant\s+[^;]*\bon\s+public\.employee_shifts\b/);
  });

  it("masks personal fields and salary according to the established roles", () => {
    expect(sql).toContain("case when public.my_role() in ('general_manager','admin_staff') then e.national_id else null end");
    expect(sql).toContain("case when public.my_role() in ('general_manager','admin_staff') then e.gender else null end");
    expect(sql).toContain("case when public.my_role() in ('general_manager','admin_staff') then e.birth_date else null end");
    expect(sql).toContain("case when public.my_role() = 'general_manager' then e.salary_due else null end");
    expect(sql).toContain("e.staff_type = 'teacher'");
  });

  it("uses SECURITY DEFINER management RPCs and explicit permission checks", () => {
    expect(sql.match(/security definer/g)?.length).toBeGreaterThanOrEqual(2);
    expect(sql.match(/public\.has_perm\('manage_staff'\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(sql).toContain("revoke all on function public.save_teacher");
    expect(sql).toContain("grant execute on function public.save_teacher");
    expect(sql).toContain("grant execute on function public.import_teachers");
    expect(sql).toContain("grant execute on function public.set_teacher_active");
    expect(sql).toContain("grant execute on function public.remove_teacher");
  });

  it("archives referenced teachers and reserves physical deletion for the general manager", () => {
    expect(sql).toContain("c.confrelid='public.employees'::regclass");
    expect(sql).toContain("update public.employees set active=false");
    expect(sql).toContain("public.my_role() <> 'general_manager'");
    expect(sql).toContain("delete from public.employees where id=p_teacher_id and staff_type='teacher'");
  });

  it("provides an explicit rollback that restores the previous view without CASCADE", () => {
    const rollbackSql = rollback.replace(/--[^\n]*/g, "").toLowerCase();
    expect(rollbackSql).toContain("drop view public.employee_directory;");
    expect(rollbackSql).not.toContain("cascade");
    expect(rollbackSql).not.toMatch(/drop\s+(table|column|index)\b/);
    expect(rollbackSql).not.toContain("drop function public.teacher_unique_key(text);");
    expect(rollbackSql).toContain("drop function public.save_teacher");
  });
});
