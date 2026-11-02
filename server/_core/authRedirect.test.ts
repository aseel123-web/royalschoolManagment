import { describe, expect, it } from "vitest";
import { buildAuthRedirectUrl } from "./authRedirect";

describe("buildAuthRedirectUrl", () => {
  it("adds the requested flow to the exact configured completion URL", () => {
    expect(buildAuthRedirectUrl("https://school.example/auth/complete", "invite"))
      .toBe("https://school.example/auth/complete?flow=invite");
    expect(buildAuthRedirectUrl("https://school.example/auth/complete", "recovery"))
      .toBe("https://school.example/auth/complete?flow=recovery");
  });

  it("allows local development over HTTP but rejects insecure public or arbitrary redirects", () => {
    expect(buildAuthRedirectUrl("http://localhost:3000/auth/complete", "invite"))
      .toBe("http://localhost:3000/auth/complete?flow=invite");
    expect(buildAuthRedirectUrl("http://school.example/auth/complete", "invite")).toBeNull();
    expect(buildAuthRedirectUrl("https://school.example/login", "invite")).toBeNull();
    expect(buildAuthRedirectUrl("javascript:alert(1)", "invite")).toBeNull();
    expect(buildAuthRedirectUrl(undefined, "invite")).toBeNull();
  });
});
