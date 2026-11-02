import { access, copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const root = process.cwd();
const destinationRoot = resolve(root, "dist/backup-assets");
const files = [
  ["scripts/restore-tool/restore-school-backup.mjs", "restore-tool/restore-school-backup.mjs"],
  ["scripts/restore-tool/package.json", "restore-tool/package.json"],
  ["docs/SCHOOL_BACKUP_RESTORE_AR.md", "RESTORE_AR.md"],
  ["supabase/001_schema.sql", "schema/001_schema.sql"],
  ["supabase/migrations/002_school_core.sql", "schema/migrations/002_school_core.sql"],
  ["supabase/migrations/003_three_roles_security.sql", "schema/migrations/003_three_roles_security.sql"],
  ["supabase/migrations/004_school_terms.sql", "schema/migrations/004_school_terms.sql"],
  ["supabase/migrations/006_period_classes_safety.sql", "schema/migrations/006_period_classes_safety.sql"],
  ["supabase/migrations/007_viewer_students_staff_only.sql", "schema/migrations/007_viewer_students_staff_only.sql"],
];
const caSource = resolve(root, "server/prod-ca-2021.crt");
const caDestination = resolve(destinationRoot, "certs/prod-ca-2021.crt");

await rm(destinationRoot, { recursive: true, force: true });
for (const [source, destination] of files) {
  const target = resolve(destinationRoot, destination);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(resolve(root, source), target);
}
try {
  await access(caSource);
  await mkdir(dirname(caDestination), { recursive: true });
  await copyFile(caSource, caDestination);
  const restoreCa = resolve(destinationRoot, "restore-tool/prod-ca-2021.crt");
  await mkdir(dirname(restoreCa), { recursive: true });
  await copyFile(caSource, restoreCa);
  console.log("Copied Supabase CA certificate to dist backup assets and restore tool.");
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  console.warn("Supabase CA certificate is absent: backup and restore operations will fail closed until server/prod-ca-2021.crt is installed.");
}
console.log(`Copied ${files.length} public backup/restore assets to dist/backup-assets.`);
