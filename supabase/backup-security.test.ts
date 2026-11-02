import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const historicalMigration = readFileSync(resolve(root, "supabase/migrations/005_google_drive_backup.sql"), "utf8");
const backupApi = readFileSync(resolve(root, "server/_core/schoolBackup.ts"), "utf8");
const clientPage = readFileSync(resolve(root, "client/src/pages/BackupsPage.tsx"), "utf8");
const restoreTool = readFileSync(resolve(root, "scripts/restore-tool/restore-school-backup.mjs"), "utf8");
const schoolApp = readFileSync(resolve(root, "client/src/pages/SchoolApp.tsx"), "utf8");
const schoolShell = readFileSync(resolve(root, "client/src/components/SchoolShell.tsx"), "utf8");
const packageJson = readFileSync(resolve(root, "package.json"), "utf8");

describe("offline backup security boundaries", () => {
  it("preserves the historical integration migration without destructive SQL or loosening its RLS", () => {
    expect(historicalMigration).toMatch(/alter table public\.school_drive_connection enable row level security/i);
    expect(historicalMigration).toMatch(/revoke all on table public\.school_drive_connection from public, anon, authenticated/i);
    expect(historicalMigration).toMatch(/revoke all on table public\.school_backup_runs from public, anon, authenticated/i);
    expect(historicalMigration).not.toMatch(/\bdrop\s+table\b|\btruncate\b/i);
  });

  it("server-checks the active general manager before status, create, and file download", () => {
    expect(backupApi.match(/requireGeneralManager\(req, res\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(backupApi).toMatch(/app\.post\("\/api\/admin\/backups\/run"/);
    expect(backupApi).toMatch(/app\.get\("\/api\/admin\/backups\/:id\/download"/);
    expect(schoolApp).toMatch(/"\/backups":"users"/);
    expect(schoolShell).toMatch(/href: "\/backups", title: "النسخ الاحتياطي", icon: HardDrive, permission: "users"/);
  });

  it("uses one read-only snapshot and never exposes protected values to the browser", () => {
    expect(backupApi).toMatch(/BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY/);
    expect(backupApi).toMatch(/process\.env\.SUPABASE_DB_URL/);
    expect(clientPage).not.toMatch(/VITE_SUPABASE_DB_URL|import\.meta\.env\.(?:SUPABASE_SERVICE_ROLE_KEY|SUPABASE_DB_URL)|process\.env\.SUPABASE_DB_URL/);
    expect(backupApi).not.toMatch(/serviceClient\.from\("school_drive_connection"\)|school_backup_runs/);
  });

  it("contains no Google OAuth implementation or Google-only dependency in the active backup feature", () => {
    expect(backupApi).not.toMatch(/\/api\/admin\/drive|googleapis|GOOGLE_DRIVE_/i);
    expect(packageJson).not.toMatch(/"googleapis"/);
    expect(clientPage).not.toMatch(/\/api\/admin\/drive|authorizationUrl|GOOGLE_DRIVE_/i);
  });

  it("exports file contents with integrity hashes and only allowed Auth account fields", () => {
    expect(backupApi).toMatch(/service\.storage\.listBuckets\(\)/);
    expect(backupApi).toMatch(/\/storage\/v1\/object\//);
    expect(backupApi).toMatch(/sha256: downloaded\.sha256/);
    expect(backupApi).toMatch(/email_confirmed_at:[\s\S]*phone_confirmed_at:[\s\S]*last_sign_in_at/);
    expect(backupApi).not.toMatch(/encrypted_password|recovery_token|user\.identities|user\.factors|access_token: user\.|refresh_token: user\./i);
  });

  it("requires explicit apply for a different restore target and performs no destructive DDL", () => {
    expect(restoreTool).toMatch(/if \(!options\.apply\)/);
    expect(restoreTool).toMatch(/source_project_fingerprint/);
    expect(restoreTool).toMatch(/ON CONFLICT DO NOTHING/);
    expect(restoreTool).not.toMatch(/\bDROP\s+TABLE\b|\bTRUNCATE\b/i);
  });
});
