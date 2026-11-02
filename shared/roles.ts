export const SCHOOL_ROLES = ["general_manager", "admin_staff", "viewer"] as const;

export type SchoolRole = (typeof SCHOOL_ROLES)[number];

const rolePermissions: Record<SchoolRole, readonly string[]> = {
  general_manager: [
    "dashboard",
    "students",
    "manage_students",
    "staff",
    "manage_staff",
    "classes",
    "admissions",
    "attendance",
    "academics",
    "fin_students",
    "expenses",
    "reports",
    "users",
    "settings",
  ],
  admin_staff: [
    "dashboard",
    "students",
    "manage_students",
    "staff",
    "manage_staff",
    "classes",
    "admissions",
    "attendance",
    "academics",
    "fin_students",
    "reports",
  ],
  viewer: ["students", "staff"],
};

export function getRolePermissions(role: string | null | undefined): string[] {
  return role && role in rolePermissions
    ? [...rolePermissions[role as SchoolRole]]
    : [];
}

export function roleLabel(role: string | null | undefined): string {
  switch (role) {
    case "general_manager": return "المدير العام";
    case "admin_staff": return "مستخدم الإدارة";
    case "viewer": return "مستخدم المشاهدة";
    default: return "حساب غير معروف";
  }
}
