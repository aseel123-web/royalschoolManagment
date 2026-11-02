import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./SchoolAuthContext.tsx", import.meta.url), "utf8");

describe("school authentication permission loading", () => {
  it("loads the active role from the authenticated user's profile and maps it locally", () => {
    expect(source).toMatch(/api\.from\("profiles"\)\.select\("id,full_name,role,active"\)/);
    expect(source).toMatch(/if \(!SCHOOL_ROLES\.includes\(p\.data\.role as SchoolRole\)\)/);
    expect(source).toMatch(/setPermissions\(getRolePermissions\(p\.data\.role\)\)/);
  });

  it("does not send a client-side query or REST request to the protected permission matrix", () => {
    expect(source).not.toMatch(/\.from\(\s*["']role_perms["']\s*\)/);
    expect(source).not.toMatch(/\/rest\/v1\/role_perms\b/i);
  });
});
