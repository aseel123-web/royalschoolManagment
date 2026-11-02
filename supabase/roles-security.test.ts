import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const migration = readFileSync(resolve(root, "supabase/migrations/003_three_roles_security.sql"), "utf8");
const viewerMigration = readFileSync(resolve(root, "supabase/migrations/007_viewer_students_staff_only.sql"), "utf8");
const adminApi = readFileSync(resolve(root, "server/_core/schoolAdmin.ts"), "utf8");
const schoolApp = readFileSync(resolve(root, "client/src/pages/SchoolApp.tsx"), "utf8");
const schoolShell = readFileSync(resolve(root, "client/src/components/SchoolShell.tsx"), "utf8");

describe("role security migration and route boundaries", () => {
  it("limits viewer to student and staff permissions without changing grants or RLS", () => {
    expect(viewerMigration).toMatch(/when 'viewer' then p = any \(array\['students','staff'\]\)/i);
    expect(viewerMigration).not.toMatch(/^\s*grant\s+[^;]*role_perms[^;]*;/im);
    expect(viewerMigration).not.toMatch(/disable row level security/i);
    expect(viewerMigration).not.toMatch(/\b(delete\s+from|drop\s+table)\b/i);
  });

  it("does not drop a table or delete application rows", () => {
    expect(migration).not.toMatch(/\bdrop\s+table\b/i);
    expect(migration).not.toMatch(/\bdelete\s+from\b/i);
  });

  it("replaces permissive policies and leaves no client DML on profiles or role_perms", () => {
    expect(migration).toMatch(/drop policy %I on public\.%I/i);
    expect(migration).toMatch(/revoke insert, update, delete on public\.profiles from public, anon, authenticated/i);
    expect(migration).toMatch(/revoke all on public\.role_perms from public, anon, authenticated/i);
    expect(migration).toMatch(/profiles_select_own_or_manager[\s\S]*?id = auth\.uid\(\) or public\.my_role\(\) = 'general_manager'/i);
  });

  it("does not treat reports or student-fee access as expense access", () => {
    expect(migration).toMatch(/create policy expenses_select on public\.expenses for select to authenticated\s+using \(public\.has_perm\('expenses'\)\)/i);
    expect(migration).toMatch(/create policy expense_payments_select on public\.expense_payments for select to authenticated\s+using \(public\.has_perm\('expenses'\)\)/i);
    expect(migration).not.toMatch(/create policy expenses_select[\s\S]*?has_perm\('reports'\)/i);
  });

  it("removes salary from direct employee reads and masks it in the directory view", () => {
    expect(migration).toMatch(/grant select \(id\) on public\.employees to authenticated/i);
    expect(migration).toMatch(/case when public\.my_role\(\) = 'general_manager' then e\.salary_due else null end as salary_due/i);
    expect(migration).toMatch(/create policy employees_select_id_only[\s\S]*?public\.can_manage_school\(\)/i);
    expect(migration).toMatch(/public\.my_role\(\) is distinct from 'general_manager'/i);
  });

  it("blocks promotions from the viewer and prevents client profile-role writes", () => {
    expect(migration).toMatch(/create policy promotions_select[\s\S]*?public\.can_manage_school\(\)/i);
    expect(migration).toMatch(/revoke insert, update, delete on public\.profiles from public, anon, authenticated/i);
    expect(migration).toMatch(/public\.can_manage_school\(\) and public\.has_perm\('students'\)/i);
  });

  it("verifies manager access to the user API from a server-validated JWT and active profile", () => {
    expect(adminApi).toMatch(/authClient\.auth\.getUser\(match\[1\]\)/);
    expect(adminApi).toMatch(/!profile\?\.active \|\| profile\.role !== "general_manager"/);
    expect(adminApi).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(adminApi).not.toMatch(/console\.(log|error).*password/i);
  });

  it("gates the expense route before mounting its page and hides it from non-expense roles", () => {
    expect(schoolApp).toMatch(/"\/expenses":"expenses"/);
    expect(schoolShell).toMatch(/href: "\/expenses"[^\n]*permission: "expenses"/);
    expect(schoolApp).toMatch(/return <SchoolShell><PageGate permission=\{routePermissions\[path\]\?\?"dashboard"\}>\{page\}<\/PageGate><\/SchoolShell>/);
  });
});
