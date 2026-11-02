import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { rootCertificates } from "node:tls";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertNoSslConnectionStringOverrides, diagnoseBackupFailure, isSupabaseTransactionPooler, loadSupabaseCa } from "./schoolBackup";

const root = resolve(import.meta.dirname, "../..");
const backupApi = readFileSync(resolve(root, "server/_core/schoolBackup.ts"), "utf8");
const clientPage = readFileSync(resolve(root, "client/src/pages/BackupsPage.tsx"), "utf8");
const restoreTool = readFileSync(resolve(root, "scripts/restore-tool/restore-school-backup.mjs"), "utf8");
const packageJson = readFileSync(resolve(root, "package.json"), "utf8");

describe("offline school backup security contract", () => {
  it("loads and validates an X.509 CA certificate from the candidate path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "royal-ca-test-"));
    const certificatePath = join(directory, "ca.crt");
    const fixture = `${rootCertificates[0]}\n`;
    try {
      await writeFile(certificatePath, fixture, "utf8");
      await expect(loadSupabaseCa([certificatePath])).resolves.toBe(fixture);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("fails closed when the CA certificate is missing or invalid", async () => {
    const directory = await mkdtemp(join(tmpdir(), "royal-ca-test-"));
    try {
      await expect(loadSupabaseCa([join(directory, "missing.crt")])).rejects.toThrow("SUPABASE_CA_CERTIFICATE_MISSING");
      const invalidPath = join(directory, "invalid.crt");
      await writeFile(invalidPath, "not a certificate", "utf8");
      await expect(loadSupabaseCa([invalidPath])).rejects.toThrow("SUPABASE_CA_CERTIFICATE_INVALID");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects SSL URL options that could replace the verified CA configuration", () => {
    expect(() => assertNoSslConnectionStringOverrides("postgresql://u:p@db.example:5432/postgres")).not.toThrow();
    expect(() => assertNoSslConnectionStringOverrides("postgresql://u:p@db.example:5432/postgres?sslmode=require")).toThrow("DATABASE_URL_SSL_OPTIONS_UNSUPPORTED");
    expect(() => assertNoSslConnectionStringOverrides("postgresql://u:p@db.example:5432/postgres?sslrootcert=%2Ftmp%2Fother.crt")).toThrow("DATABASE_URL_SSL_OPTIONS_UNSUPPORTED");
  });

  it("loads the project CA and requires verified TLS for backup and restore clients", async () => {
    const caPath = resolve(root, "server/prod-ca-2021.crt");
    const officialCa = readFileSync(caPath, "utf8");
    await expect(loadSupabaseCa([caPath])).resolves.toBe(officialCa);
    expect(backupApi).toMatch(/ssl:\s*\{\s*ca,\s*rejectUnauthorized:\s*true\s*\}/);
    expect(restoreTool).toMatch(/ssl:\s*\{\s*ca,\s*rejectUnauthorized:\s*true\s*\}/);
    expect(backupApi).not.toMatch(/rejectUnauthorized:\s*false/);
    expect(restoreTool).not.toMatch(/rejectUnauthorized:\s*false/);
  });

  it("requires general-manager checks on status, create and download routes", () => {
    expect(backupApi.match(/requireGeneralManager\(req, res\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(backupApi).toMatch(/\/api\/admin\/backups\/run/);
    expect(backupApi).toMatch(/\/api\/admin\/backups\/:id\/download/);
  });

  it("uses read-only consistent PostgreSQL access and server-only credentials", () => {
    expect(backupApi).toMatch(/BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY/);
    expect(backupApi).toMatch(/SUPABASE_DB_URL/);
    expect(backupApi).toMatch(/DATABASE_PUBLIC_TABLES_EMPTY/);
    const tableList = backupApi.indexOf("const tableNames = tableResult.rows.map");
    const countUpdate = backupApi.indexOf("tables_total: tableNames.length", tableList);
    const constraintsRead = backupApi.indexOf("const constraints = await getConstraintMetadata", tableList);
    expect(tableList).toBeGreaterThanOrEqual(0);
    expect(countUpdate).toBeGreaterThan(tableList);
    expect(constraintsRead).toBeGreaterThan(countUpdate);
    expect(clientPage).not.toMatch(/VITE_SUPABASE_DB_URL|import\.meta\.env\.(?:SUPABASE_SERVICE_ROLE_KEY|SUPABASE_DB_URL)|process\.env\.SUPABASE_DB_URL/);
    expect(backupApi).toMatch(/left\(c\.relname, length\('school_backup_'\)\) <> 'school_backup_'/);
    expect(backupApi).toMatch(/left\(c\.relname, length\('school_drive_'\)\) <> 'school_drive_'/);
  });

  it("does not include Google Drive OAuth routes or a googleapis runtime dependency", () => {
    expect(backupApi).not.toMatch(/\/api\/admin\/drive|googleapis|GOOGLE_DRIVE_/i);
    expect(packageJson).not.toMatch(/"googleapis"/);
    expect(clientPage).not.toMatch(/\/api\/admin\/drive|authorizationUrl|GOOGLE_DRIVE_/i);
  });

  it("exports actual Storage object content and only the allowed basic account fields", () => {
    expect(backupApi).toMatch(/service\.storage\.listBuckets\(\)/);
    expect(backupApi).toMatch(/\/storage\/v1\/object\//);
    expect(backupApi).toMatch(/sha256: downloaded\.sha256/);
    expect(backupApi).toMatch(/password hashes|access\/refresh tokens/);
    expect(backupApi).not.toMatch(/encrypted_password|recovery_token|session_id|user\.identities/i);
  });

  it("requires an explicit apply flag and rejects restoring into the source project", () => {
    expect(restoreTool).toMatch(/if \(!options\.apply\)/);
    expect(restoreTool).toMatch(/source_project_fingerprint/);
    expect(restoreTool).toMatch(/ON CONFLICT DO NOTHING/);
    expect(restoreTool).not.toMatch(/\bDROP\s+TABLE\b|\bTRUNCATE\b/i);
  });

  it("turns common PostgreSQL and filesystem failures into safe actionable diagnostics", () => {
    const authError = Object.assign(new Error("password authentication failed for user postgres"), { code: "28P01" });
    const auth = diagnoseBackupFailure(authError, "الاتصال بخادم PostgreSQL");
    expect(auth.code).toBe("DATABASE_AUTH_FAILED");
    expect(auth.message).toContain("تحقق من اسم المستخدم وكلمة المرور");
    expect(auth.message).not.toContain("password authentication failed");

    const lockError = Object.assign(new Error("advisory locks are not supported in transaction pooling mode"), { code: "0A000" });
    expect(diagnoseBackupFailure(lockError, "التحقق من قفل النسخ في قاعدة البيانات").code).toBe("DATABASE_ADVISORY_LOCK_UNSUPPORTED");
    expect(diagnoseBackupFailure(Object.assign(new Error("disk full"), { code: "ENOSPC" }), "تهيئة مساحة مؤقتة").code).toBe("BACKUP_TEMP_STORAGE_FULL");
  });

  it("detects Supabase transaction-mode pooler URLs without exposing credentials", () => {
    expect(isSupabaseTransactionPooler("postgresql://user:secret@aws-0-region.pooler.supabase.com:6543/postgres")).toBe(true);
    expect(isSupabaseTransactionPooler("postgresql://user:secret@aws-0-region.pooler.supabase.com:5432/postgres")).toBe(false);
    expect(isSupabaseTransactionPooler("not-a-database-url")).toBe(false);
  });
});
