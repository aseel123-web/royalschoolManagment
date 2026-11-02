import { describe, expect, it } from "vitest";
import { safeZipSegment } from "./backupSecurity";

describe("safe ZIP path segments", () => {
  it("encodes traversal and separators without collisions", () => {
    expect(safeZipSegment(".." )).toBe("%2E%2E");
    expect(safeZipSegment(".")).toBe("%2E");
    expect(safeZipSegment("a/b\\c")).toBe("a%2Fb%5Cc");
    expect(safeZipSegment("student\u0000photo.jpg")).toBe("student%00photo.jpg");
    expect(safeZipSegment("%2F")).not.toBe(safeZipSegment("/"));
    expect(safeZipSegment("")).toBe("%EMPTY");
  });
});
