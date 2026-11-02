import { describe, expect, it } from "vitest";
import { getRolePermissions, SCHOOL_ROLES } from "./roles";

describe("School role allow-list", () => {
  it("contains only the three requested stable role codes", () => {
    expect(SCHOOL_ROLES).toEqual(["general_manager", "admin_staff", "viewer"]);
  });

  it("grants the general manager all privileged sections", () => {
    const permissions = getRolePermissions("general_manager");
    for (const permission of ["dashboard", "students", "manage_students", "staff", "manage_staff", "fin_students", "expenses", "reports", "users", "settings"]) {
      expect(permissions).toContain(permission);
    }
  });

  it("lets administrative staff manage school and student fees, but not expenses or users", () => {
    const permissions = getRolePermissions("admin_staff");
    for (const permission of ["students", "manage_students", "staff", "manage_staff", "classes", "admissions", "attendance", "academics", "fin_students", "reports"]) {
      expect(permissions).toContain(permission);
    }
    for (const forbidden of ["expenses", "users", "settings", "salary_read"]) {
      expect(permissions).not.toContain(forbidden);
    }
  });

  it("limits the viewer to read-only student and staff sections", () => {
    const permissions = getRolePermissions("viewer");
    expect(permissions).toEqual(["students", "staff"]);
    for (const forbidden of ["dashboard", "classes", "manage_students", "manage_staff", "fin_students", "expenses", "reports", "users", "settings", "academics", "admissions", "attendance"]) {
      expect(permissions).not.toContain(forbidden);
    }
  });

  it("fails closed for unknown or absent role codes", () => {
    expect(getRolePermissions("legacy_custom_role")).toEqual([]);
    expect(getRolePermissions(undefined)).toEqual([]);
  });
});
