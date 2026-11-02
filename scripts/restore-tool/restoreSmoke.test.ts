import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = resolve(import.meta.dirname, "restore-school-backup.mjs");
const projectRoot = resolve(import.meta.dirname, "../../..");
const hash = (value: Buffer) => createHash("sha256").update(value).digest("hex");

async function createFixture(root: string) {
  const tablePath = "database/public/students.ndjson";
  const accountsPath = "auth/users.json";
  const tableContent = Buffer.from('{"id":"student-1","name":"تجريبي"}\n');
  const accountsContent = Buffer.from("[]");
  await mkdir(join(root, "database/public"), { recursive: true });
  await mkdir(join(root, "auth"), { recursive: true });
  await writeFile(join(root, tablePath), tableContent);
  await writeFile(join(root, accountsPath), accountsContent);
  const manifest = {
    format: "royalschool-data-backup-v2",
    created_at: "2026-10-29T00:00:00.000Z",
    source_project_fingerprint: "0123456789abcdef0123",
    database: {
      table_count: 1,
      row_count: 1,
      tables: [{
        name: "students",
        file: tablePath,
        rows: 1,
        columns: [
          { name: "id", data_type: "uuid", generated: "NEVER", identity_generation: null, sequence_backed: false },
          { name: "name", data_type: "text", generated: "NEVER", identity_generation: null, sequence_backed: false },
        ],
        primary_key: ["id"],
        foreign_keys: [],
      }],
    },
    auth_users: { file: accountsPath, count: 0 },
    storage: { bucket_count: 0, object_count: 0, buckets: [] },
    integrity: { files: [
      { path: tablePath, size: tableContent.length, sha256: hash(tableContent) },
      { path: accountsPath, size: accountsContent.length, sha256: hash(accountsContent) },
    ] },
  };
  await writeFile(join(root, "manifest.json"), JSON.stringify(manifest, null, 2));
}

describe("restore tool offline preflight smoke test", () => {
  it("validates a complete fixture and makes no writes without --apply", async () => {
    const root = await mkdtemp(join(tmpdir(), "royal-backup-smoke-"));
    try {
      await createFixture(root);
      const output = execFileSync(process.execPath, [script, "--backup-dir", root], { cwd: projectRoot, encoding: "utf8" });
      expect(output).toContain("نسخة Royal School سليمة");
      expect(output).toContain("لم تُجرَ أي كتابة");
      await expect(readFile(join(root, "database/public/students.ndjson"), "utf8")).resolves.toContain("student-1");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a modified table before any database connection is required", async () => {
    const root = await mkdtemp(join(tmpdir(), "royal-backup-tamper-"));
    try {
      await createFixture(root);
      await writeFile(join(root, "database/public/students.ndjson"), '{"id":"tampered"}\n');
      expect(() => execFileSync(process.execPath, [script, "--backup-dir", root], { cwd: projectRoot, encoding: "utf8", stdio: "pipe" })).toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
