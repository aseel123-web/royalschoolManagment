import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createZip } from "./schoolBackup";

describe("backup archive packaging", () => {
  it("creates a readable ZIP with the complete input tree and valid CRCs", async () => {
    const root = await mkdtemp(join(tmpdir(), "royal-zip-test-"));
    const input = join(root, "input");
    const archive = join(root, "backup.zip");
    try {
      await mkdir(join(input, "database/public"), { recursive: true });
      await mkdir(join(input, "storage/objects/files"), { recursive: true });
      await writeFile(join(input, "manifest.json"), '{"format":"royalschool-data-backup-v2"}');
      await writeFile(join(input, "database/public/students.ndjson"), '{"id":"test-student"}\n');
      await writeFile(join(input, "storage/objects/files/photo.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

      await createZip(input, archive);
      const output = execFileSync("python3", ["-c", [
        "import sys, zipfile",
        "z=zipfile.ZipFile(sys.argv[1])",
        "assert z.testzip() is None",
        "names=set(z.namelist())",
        "assert {'manifest.json','database/public/students.ndjson','storage/objects/files/photo.jpg'} <= names",
        "assert z.read('database/public/students.ndjson') == b'{\\\"id\\\":\\\"test-student\\\"}\\n'",
      ].join(";"), archive], { encoding: "utf8" });
      expect(output).toBe("");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
