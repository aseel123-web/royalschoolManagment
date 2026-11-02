import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipArchive } from "archiver";
import { Client } from "pg";
import type { Express, Request, Response } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireGeneralManager } from "./schoolAdmin";
import { encryptBackupFile } from "./backupCrypto";
import { safeZipSegment } from "./backupSecurity";
import { assertNoSensitiveColumns, orderBackupTables, serializeBackupRow, type BackupColumn, type BackupForeignKey, type BackupTable } from "./backupFormat";

const PAGE_SIZE = 500;
const STORAGE_PAGE_SIZE = 100;
const BACKUP_LOCK_ID = 728193041;
const DOWNLOAD_TTL_MS = 30 * 60 * 1000;
const MAX_HISTORY = 10;
const MANIFEST_FORMAT = "royalschool-data-backup-v2";
const BYTEA_MARKER = "__royal_school_backup_bytea_v1";

type BucketManifest = {
  name: string;
  public: boolean;
  file_size_limit: number | null;
  allowed_mime_types: string[] | null;
  objects: Array<{ path: string; archive_path: string; size: number; sha256: string; content_type: string | null }>;
};

type BackupRun = {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  stage: string;
  progress_percent: number;
  tables_total: number;
  tables_completed: number;
  rows_total: number;
  storage_buckets_total: number;
  storage_objects_total: number;
  file_name: string | null;
  archive_bytes: number | null;
  archive_sha256: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  encrypted: boolean;
  download_available: boolean;
};

type BackupJob = {
  run: BackupRun;
  workDirectory: string | null;
  filePath: string | null;
  expiryTimer: NodeJS.Timeout | null;
};

const RUNS = new Map<string, BackupJob>();
let ACTIVE_RUN_ID: string | null = null;

function noStore(res: Response) {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.set("Pragma", "no-cache");
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "no-referrer");
}

function jsonReplyError(res: Response, status: number, error: string) {
  noStore(res);
  res.status(status).json({ error });
}

function serviceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function patchRun(id: string, patch: Partial<BackupRun>) {
  const job = RUNS.get(id);
  if (!job) return;
  Object.assign(job.run, patch);
  job.run.download_available = Boolean(job.filePath) && job.run.status === "completed";
}

function publicRun(job: BackupJob): BackupRun {
  return { ...job.run, download_available: Boolean(job.filePath) && job.run.status === "completed" };
}

function safeErrorMessage(code: string): string {
  if (code === "BACKUP_ALREADY_RUNNING") return "توجد نسخة أخرى قيد الإنشاء؛ لم تبدأ هذه العملية.";
  if (code === "DATABASE_URL_MISSING") return "إعداد اتصال PostgreSQL غير مكتمل على الخادم؛ لم تُنشأ نسخة.";
  if (code === "DATABASE_URL_INVALID") return "صيغة SUPABASE_DB_URL غير صحيحة؛ استخدم رابط PostgreSQL من لوحة Supabase ولا تشارك كلمة المرور.";
  if (code === "DATABASE_AUTH_FAILED") return "رفض PostgreSQL تسجيل الدخول؛ تحقق من اسم المستخدم وكلمة المرور داخل SUPABASE_DB_URL.";
  if (code === "DATABASE_NOT_FOUND") return "قاعدة البيانات المحددة في SUPABASE_DB_URL غير موجودة؛ تحقق من اسم قاعدة المدرسة والمشروع.";
  if (code === "DATABASE_PERMISSION_DENIED") return "اتصل الخادم بقاعدة البيانات لكن دور الاتصال لا يملك صلاحية قراءة جداول المدرسة أو بيانات المخطط.";
  if (code === "DATABASE_TLS_FAILED") return "فشل التحقق من شهادة TLS لقاعدة PostgreSQL؛ استخدم رابط الاتصال الرسمي ولا تعطل التحقق من الشهادة.";
  if (code === "SUPABASE_CA_CERTIFICATE_MISSING") return "شهادة CA الرسمية لقاعدة Supabase غير موجودة؛ أضفها من إعدادات SSL في Supabase إلى server/prod-ca-2021.crt أو عيّن SUPABASE_DB_CA_PATH.";
  if (code === "SUPABASE_CA_CERTIFICATE_INVALID") return "ملف CA المخصص غير صالح أو منتهي الصلاحية؛ نزّل شهادة قاعدة البيانات من لوحة Supabase ولا تستخدم شهادة غير موثقة.";
  if (code === "DATABASE_URL_SSL_OPTIONS_UNSUPPORTED") return "احذف خيارات SSL من SUPABASE_DB_URL؛ يضبط التطبيق شهادة CA والتحقق من المضيف بصورة آمنة.";
  if (code === "DATABASE_CONNECTION_TIMEOUT") return "انتهت مهلة الاتصال بـ PostgreSQL؛ تحقق من الشبكة والمنفذ والسماح بالاتصال من localhost.";
  if (code === "DATABASE_CONNECTION_FAILED") return "تعذر الاتصال بـ PostgreSQL؛ تحقق من SUPABASE_DB_URL والمضيف والمنفذ واستخدم Direct أو Session Pooler، لا Transaction Pooler.";
  if (code === "DATABASE_ADVISORY_LOCK_UNSUPPORTED") return "خادم الاتصال لا يدعم قفل الجلسة المطلوب للنسخ؛ استخدم Direct connection أو Session Pooler بدل Transaction Pooler.";
  if (code === "DATABASE_TRANSACTION_POOLER_UNSUPPORTED") return "لا يدعم الخادم متعدد النسخ قفل النسخ عبر Transaction Pooler؛ استخدم Direct connection أو Session Pooler (وضع session).";
  if (code === "DATABASE_PUBLIC_TABLES_EMPTY") return "لم يُعثر على جداول بيانات في مخطط public؛ تحقق من أن SUPABASE_DB_URL يشير إلى قاعدة المدرسة الصحيحة.";
  if (code === "DATABASE_FEATURE_UNSUPPORTED") return "خادم PostgreSQL أو وسيط الاتصال لا يدعم ميزة مطلوبة للنسخ؛ استخدم Direct connection أو Session Pooler.";
  if (code === "BACKUP_TEMP_STORAGE_FULL") return "المساحة المؤقتة على الجهاز/الخادم ممتلئة؛ حرر مساحة في مجلد النظام المؤقت ثم أعد المحاولة.";
  if (code === "BACKUP_TEMP_STORAGE_PERMISSION") return "لا يملك الخادم صلاحية الكتابة إلى مجلد النظام المؤقت؛ تحقق من صلاحيات تشغيل Node.js.";
  if (code === "BACKUP_TEMP_STORAGE_UNAVAILABLE") return "تعذر إنشاء ملفات مؤقتة للنسخة؛ تحقق من توفر مجلد النظام المؤقت وصلاحية الكتابة إليه.";
  if (code === "SUPABASE_STORAGE_NOT_CONFIGURED") return "إعداد Supabase Storage الخادمي غير مكتمل؛ لم تُنشأ نسخة.";
  if (code === "AUTH_USER_EXPORT_FAILED" || code === "AUTH_USER_EXPORT_LIMIT" || code === "AUTH_USER_EXPORT_UNRESTORABLE") return "تعذر قراءة الحسابات الأساسية كاملة أو توجد حسابات بلا بريد/هاتف يمكن الاستعادة به؛ أُلغيت النسخة.";
  if (code.startsWith("SENSITIVE_PUBLIC_COLUMN:")) return "أوقف فحص الأمان التصدير لأن جدولًا عامًا يحتوي عمودًا حساسًا؛ لم تُنشأ نسخة. راجع سجل الخادم دون توسيع نطاق التصدير.";
  if (code.startsWith("STORAGE_")) return "تعذر نسخ Bucket أو ملف من Supabase Storage؛ لم تُعلن النسخة مكتملة.";
  if (code === "BACKUP_ASSET_MISSING") return "ملفات أداة الاستعادة أو migrations غير متوفرة على الخادم؛ لم تُنشأ نسخة.";
  if (code === "NON_DEFERRABLE_FOREIGN_KEY_CYCLE") return "اكتشف النظام علاقة غير قابلة للترتيب بين جداول قاعدة البيانات؛ لم تُنشأ نسخة قابلة للاستعادة.";
  return "فشلت عملية النسخ؛ لم تُعلن النسخة مكتملة. راجع إعدادات الخادم وسجل الخطأ ثم أعد المحاولة.";
}

type ErrorLike = Error & { code?: unknown; syscall?: unknown; cause?: unknown };

function errorFields(error: unknown): { message: string; code: string; name: string } {
  const value = error && typeof error === "object" ? error as ErrorLike : null;
  return {
    message: value && typeof value.message === "string" ? value.message : typeof error === "string" ? error : "",
    code: value && typeof value.code === "string" ? value.code : "",
    name: value && typeof value.name === "string" ? value.name : "Error",
  };
}

function classifyBackupError(error: unknown, stage: string): string {
  const { message, code } = errorFields(error);
  const normalized = message.toLowerCase();
  if (/^[A-Z0-9_]+(?::[A-Za-z0-9_-]+)?$/.test(message)) return message;
  if (["28P01", "28000"].includes(code) || /password authentication failed|authentication failed/.test(normalized)) return "DATABASE_AUTH_FAILED";
  if (code === "3D000" || /database .* does not exist/.test(normalized)) return "DATABASE_NOT_FOUND";
  if (code === "42501" || /permission denied/.test(normalized)) return "DATABASE_PERMISSION_DENIED";
  if (/advisory.*(not supported|unsupported|transaction pool)|(?:not supported|unsupported).*advisory/i.test(message)) return "DATABASE_ADVISORY_LOCK_UNSUPPORTED";
  if (/CERT_|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code) || /certificate verify|self[- ]signed certificate|tls.*certificate/.test(normalized)) return "DATABASE_TLS_FAILED";
  if (["ETIMEDOUT", "ESOCKETTIMEDOUT"].includes(code) || /connect timeout|connection timed out/.test(normalized)) return "DATABASE_CONNECTION_TIMEOUT";
  if (["ENOSPC", "EDQUOT"].includes(code)) return "BACKUP_TEMP_STORAGE_FULL";
  if (["EACCES", "EPERM", "EROFS"].includes(code)) return "BACKUP_TEMP_STORAGE_PERMISSION";
  if (["ENOENT", "ENOTDIR"].includes(code) && /تهيئة|ضغط|ZIP/i.test(stage)) return "BACKUP_TEMP_STORAGE_UNAVAILABLE";
  if (["EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH"].includes(code) || code.startsWith("08")) return "DATABASE_CONNECTION_FAILED";
  if (code === "0A000" && /قفل|lock/i.test(stage)) return "DATABASE_ADVISORY_LOCK_UNSUPPORTED";
  if (code === "0A000" || /feature .* not supported|not supported by (?:this )?(?:pooler|server)/i.test(normalized)) return "DATABASE_FEATURE_UNSUPPORTED";
  if (/no space left|disk quota exceeded/.test(normalized)) return "BACKUP_TEMP_STORAGE_FULL";
  if (/permission denied|read-only file system/.test(normalized) && /تهيئة|ضغط|ملف|zip/i.test(stage)) return "BACKUP_TEMP_STORAGE_PERMISSION";
  if (/connect|socket|network|dns|host/i.test(normalized) && /database|قاعدة|postgres|قفل|lock/i.test(stage)) return "DATABASE_CONNECTION_FAILED";
  return "UNKNOWN";
}

function diagnosticStage(stage: string): string {
  if (/تهيئة/.test(stage)) return "تهيئة الملفات المؤقتة";
  if (/PostgreSQL|قاعدة البيانات|جدول|قفل/.test(stage)) return "اتصال/قراءة PostgreSQL";
  if (/Storage|Bucket|ملف /.test(stage)) return "Supabase Storage";
  if (/ضغط|ZIP|تشفير/.test(stage)) return "إنشاء الأرشيف";
  return "مرحلة النسخ";
}

export function isSupabaseTransactionPooler(connectionString: string): boolean {
  try {
    const url = new URL(connectionString.trim());
    return url.hostname.toLowerCase().endsWith(".pooler.supabase.com") && url.port === "6543";
  } catch {
    return false;
  }
}

export function assertNoSslConnectionStringOverrides(connectionString: string): void {
  let url: URL;
  try { url = new URL(connectionString.trim()); } catch { throw new Error("DATABASE_URL_INVALID"); }
  const sslOptions = new Set(["sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword"]);
  for (const key of url.searchParams.keys()) {
    if (sslOptions.has(key.toLowerCase())) throw new Error("DATABASE_URL_SSL_OPTIONS_UNSUPPORTED");
  }
}

export async function loadSupabaseCa(candidatePaths?: string[]): Promise<string> {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const configuredPath = process.env.SUPABASE_DB_CA_PATH?.trim();
  const paths = candidatePaths ?? (configuredPath ? [resolve(configuredPath)] : [
    resolve(process.cwd(), "server", "prod-ca-2021.crt"),
    resolve(process.cwd(), "dist", "backup-assets", "certs", "prod-ca-2021.crt"),
    resolve(moduleDirectory, "prod-ca-2021.crt"),
    resolve(moduleDirectory, "backup-assets", "certs", "prod-ca-2021.crt"),
    resolve(moduleDirectory, "../../server/prod-ca-2021.crt"),
  ]);
  for (const path of paths) {
    let contents: string;
    try { contents = await fs.readFile(path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    try {
      const certificate = new X509Certificate(contents);
      if (!certificate.ca || certificate.subject !== certificate.issuer || Date.parse(certificate.validTo) < Date.now()) {
        throw new Error("invalid CA certificate properties");
      }
    } catch {
      throw new Error("SUPABASE_CA_CERTIFICATE_INVALID");
    }
    return contents;
  }
  throw new Error("SUPABASE_CA_CERTIFICATE_MISSING");
}

export function diagnoseBackupFailure(error: unknown, stage: string) {
  const code = classifyBackupError(error, stage);
  return { code, message: safeErrorMessage(code), stage: diagnosticStage(stage) };
}

function quoteIdentifier(value: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) throw new Error("DATABASE_IDENTIFIER_INVALID");
  return `"${value.replaceAll('"', '""')}"`;
}

function normalizeDbValue(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return { [BYTEA_MARKER]: value.toString("base64") };
  if (Array.isArray(value)) return value.map(normalizeDbValue);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, normalizeDbValue(child)]));
  }
  return value;
}

async function writeJsonLines(filePath: string, rows: Array<Record<string, unknown>>, columns: BackupColumn[]) {
  const output = createWriteStream(filePath, { flags: "a", mode: 0o600 });
  try {
    for (const row of rows) {
      const normalized = serializeBackupRow(Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalizeDbValue(value)])), columns);
      if (!output.write(`${JSON.stringify(normalized)}\n`)) await once(output, "drain");
    }
  } finally {
    output.end();
    await once(output, "close");
  }
}

async function getConstraintMetadata(client: Client, tableNames: string[]) {
  const primaryResult = await client.query<{
    table_name: string;
    constraint_name: string;
    column_name: string;
    ordinal_position: number;
  }>(
    `SELECT source.relname AS table_name, con.conname AS constraint_name, attribute.attname AS column_name, keys.ordinality AS ordinal_position
     FROM pg_constraint con
     JOIN pg_class source ON source.oid = con.conrelid
     JOIN pg_namespace source_ns ON source_ns.oid = source.relnamespace
     CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS keys(attnum, ordinality)
     JOIN pg_attribute attribute ON attribute.attrelid = source.oid AND attribute.attnum = keys.attnum
     WHERE con.contype = 'p' AND source_ns.nspname = 'public' AND source.relname = ANY($1::text[])
     ORDER BY source.relname, con.conname, keys.ordinality`,
    [tableNames],
  );
  const foreignResult = await client.query<{
    table_name: string;
    constraint_name: string;
    column_name: string;
    referenced_schema: string;
    referenced_table: string;
    referenced_column: string;
    deferrable: boolean;
    ordinal_position: number;
  }>(
    `SELECT source.relname AS table_name, con.conname AS constraint_name,
            source_attribute.attname AS column_name, target_ns.nspname AS referenced_schema,
            target.relname AS referenced_table, target_attribute.attname AS referenced_column,
            con.condeferrable AS deferrable, keys.ordinality AS ordinal_position
     FROM pg_constraint con
     JOIN pg_class source ON source.oid = con.conrelid
     JOIN pg_namespace source_ns ON source_ns.oid = source.relnamespace
     JOIN pg_class target ON target.oid = con.confrelid
     JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
     CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS keys(source_attnum, target_attnum, ordinality)
     JOIN pg_attribute source_attribute ON source_attribute.attrelid = source.oid AND source_attribute.attnum = keys.source_attnum
     JOIN pg_attribute target_attribute ON target_attribute.attrelid = target.oid AND target_attribute.attnum = keys.target_attnum
     WHERE con.contype = 'f' AND source_ns.nspname = 'public' AND source.relname = ANY($1::text[])
     ORDER BY source.relname, con.conname, keys.ordinality`,
    [tableNames],
  );

  const primaryKeys = new Map<string, Map<string, string[]>>();
  for (const row of primaryResult.rows) {
    const tableConstraints = primaryKeys.get(row.table_name) ?? new Map<string, string[]>();
    const columns = tableConstraints.get(row.constraint_name) ?? [];
    columns[row.ordinal_position - 1] = row.column_name;
    tableConstraints.set(row.constraint_name, columns);
    primaryKeys.set(row.table_name, tableConstraints);
  }

  const foreignKeys = new Map<string, Map<string, BackupForeignKey>>();
  for (const row of foreignResult.rows) {
    const tableConstraints = foreignKeys.get(row.table_name) ?? new Map<string, BackupForeignKey>();
    const constraint = tableConstraints.get(row.constraint_name) ?? {
      name: row.constraint_name,
      columns: [],
      referenced_schema: row.referenced_schema,
      referenced_table: row.referenced_table,
      referenced_columns: [],
      deferrable: row.deferrable,
    };
    constraint.columns[row.ordinal_position - 1] = row.column_name;
    constraint.referenced_columns[row.ordinal_position - 1] = row.referenced_column;
    tableConstraints.set(row.constraint_name, constraint);
    foreignKeys.set(row.table_name, tableConstraints);
  }

  return { primaryKeys, foreignKeys };
}

async function exportPublicTables(directory: string, update: (patch: Partial<BackupRun>) => void) {
  const connectionString = process.env.SUPABASE_DB_URL?.trim();
  if (!connectionString) throw new Error("DATABASE_URL_MISSING");
  if (!/^postgres(?:ql)?:\/\//i.test(connectionString.trim())) throw new Error("DATABASE_URL_INVALID");
  assertNoSslConnectionStringOverrides(connectionString);
  const ca = await loadSupabaseCa();
  let client: Client;
  try {
    client = new Client({ connectionString, ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 15000, query_timeout: 120000 });
  } catch {
    throw new Error("DATABASE_URL_INVALID");
  }
  let locked = false;
  try {
    update({ stage: "الاتصال بخادم PostgreSQL", started_at: new Date().toISOString(), progress_percent: 2 });
    await client.connect();
    const transactionPooler = isSupabaseTransactionPooler(connectionString);
    if (transactionPooler) {
      if (process.env.NODE_ENV !== "development") throw new Error("DATABASE_TRANSACTION_POOLER_UNSUPPORTED");
      // Local dev uses one Node process and ACTIVE_RUN_ID as its process-level mutex.
      // Session advisory locks are not reliable through Supabase's transaction pooler.
      console.warn("[school-backup] Transaction Pooler detected in development; using process-local backup lock");
      update({ stage: "اتصال PostgreSQL عبر Transaction Pooler المحلي", progress_percent: 3 });
    } else {
      update({ stage: "التحقق من قفل النسخ في قاعدة البيانات", progress_percent: 3 });
      const lock = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS acquired", [BACKUP_LOCK_ID]);
      if (!lock.rows[0]?.acquired) throw new Error("BACKUP_ALREADY_RUNNING");
      locked = true;
    }
    update({ stage: "بدء لقطة PostgreSQL للقراءة فقط", progress_percent: 3 });
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    update({ stage: "اكتشاف جداول قاعدة المدرسة", progress_percent: 4 });
    const tableResult = await client.query<{ tablename: string }>(
      `SELECT c.relname AS tablename
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
         AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = c.oid)
         AND left(c.relname, length('school_backup_')) <> 'school_backup_'
         AND left(c.relname, length('school_drive_')) <> 'school_drive_'
       ORDER BY c.relname`,
    );
    const tableNames = tableResult.rows.map(row => row.tablename);
    update({
      status: "running",
      stage: "فحص قيود وعلاقات جداول المدرسة",
      tables_total: tableNames.length,
      tables_completed: 0,
      rows_total: 0,
      progress_percent: 5,
    });
    if (!tableNames.length) throw new Error("DATABASE_PUBLIC_TABLES_EMPTY");
    const constraints = await getConstraintMetadata(client, tableNames);
    const tables: BackupTable[] = [];
    let rowsTotal = 0;
    update({ stage: "تصدير جداول قاعدة البيانات ضمن لقطة قراءة متسقة", progress_percent: 6 });

    for (let index = 0; index < tableNames.length; index += 1) {
      const table = tableNames[index];
      const qualified = `public.${quoteIdentifier(table)}`;
      const columnResult = await client.query<{
        column_name: string;
        data_type: string;
        udt_name: string;
        is_nullable: string;
        is_generated: "NEVER" | "ALWAYS";
        is_identity: "YES" | "NO";
        identity_generation: "ALWAYS" | "BY DEFAULT" | null;
        column_default: string | null;
      }>(
        `SELECT column_name, data_type, udt_name, is_nullable, is_generated, is_identity, identity_generation, column_default
         FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
        [table],
      );
      assertNoSensitiveColumns(table, columnResult.rows.map(column => ({ name: column.column_name })));
      const columns: BackupColumn[] = columnResult.rows.map(column => ({
        name: column.column_name,
        data_type: column.data_type,
        udt_name: column.udt_name,
        nullable: column.is_nullable === "YES",
        generated: column.is_generated,
        identity_generation: column.identity_generation,
        sequence_backed: column.is_identity === "YES" || Boolean(column.column_default?.startsWith("nextval(")),
      }));
      const countResult = await client.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM ${qualified}`);
      const rowCount = Number(countResult.rows[0]?.count ?? 0);
      if (!Number.isSafeInteger(rowCount) || rowCount < 0) throw new Error(`ROW_COUNT_INVALID:${table}`);
      const file = `database/public/${safeZipSegment(table)}.ndjson`;
      const filePath = join(directory, file);
      await fs.mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
      await fs.writeFile(filePath, "", { mode: 0o600, flag: "w" });
      let exportedRows = 0;
      for (let offset = 0; offset < rowCount; offset += PAGE_SIZE) {
        const page = await client.query<Record<string, unknown>>(
          `SELECT * FROM ${qualified} ORDER BY tableoid, ctid OFFSET $1 LIMIT $2`,
          [offset, PAGE_SIZE],
        );
        if (!page.rows.length) throw new Error(`DATABASE_PAGE_INCOMPLETE:${table}`);
        await writeJsonLines(filePath, page.rows, columns);
        exportedRows += page.rows.length;
        const progress = Math.min(38, 4 + Math.round(((index + Math.min(1, exportedRows / Math.max(1, rowCount))) / Math.max(1, tableNames.length)) * 34));
        update({ stage: `تصدير جدول ${table}`, tables_completed: index, rows_total: rowsTotal + exportedRows, progress_percent: progress });
      }
      if (exportedRows !== rowCount) throw new Error(`DATABASE_ROW_COUNT_MISMATCH:${table}`);
      rowsTotal += rowCount;
      const pks = [...(constraints.primaryKeys.get(table)?.values() ?? [])][0] ?? [];
      tables.push({
        name: table,
        file,
        rows: rowCount,
        columns,
        primary_key: pks,
        foreign_keys: [...(constraints.foreignKeys.get(table)?.values() ?? [])],
      });
      update({ stage: `اكتمل جدول ${table}`, tables_completed: index + 1, rows_total: rowsTotal, progress_percent: Math.min(40, 4 + Math.round(((index + 1) / Math.max(1, tableNames.length)) * 36)) });
    }

    const restoreOrder = orderBackupTables(tables);
    await client.query("COMMIT");
    return { tables, rowsTotal, restoreOrder };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock($1::bigint)", [BACKUP_LOCK_ID]).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

async function exportAuthUsers(service: SupabaseClient, filePath: string) {
  const rows: Array<Record<string, unknown>> = [];
  let reachedEnd = false;
  for (let page = 1; page <= 100; page += 1) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("AUTH_USER_EXPORT_FAILED");
    const exportRows = data.users.map(user => ({
      id: user.id,
      email: user.email ?? null,
      phone: user.phone ?? null,
      created_at: user.created_at ?? null,
      updated_at: user.updated_at ?? null,
      email_confirmed_at: user.email_confirmed_at ?? null,
      phone_confirmed_at: user.phone_confirmed_at ?? null,
      last_sign_in_at: user.last_sign_in_at ?? null,
    }));
    if (exportRows.some(user => !user.email && !user.phone)) throw new Error("AUTH_USER_EXPORT_UNRESTORABLE");
    rows.push(...exportRows);
    if (data.users.length < 1000) { reachedEnd = true; break; }
  }
  if (!reachedEnd) throw new Error("AUTH_USER_EXPORT_LIMIT");
  await fs.mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  await fs.writeFile(filePath, JSON.stringify(rows, null, 2), { mode: 0o600 });
  return rows.length;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function downloadStorageObject(bucket: string, objectPath: string, destination: string) {
  const baseUrl = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!baseUrl || !key) throw new Error("SUPABASE_STORAGE_NOT_CONFIGURED");
  const encodedPath = objectPath.split("/").map(segment => encodeURIComponent(segment)).join("/");
  const url = `${baseUrl.replace(/\/$/, "")}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`;
  const response = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(120000) });
  if (!response.ok || !response.body) throw new Error("STORAGE_DOWNLOAD_FAILED");
  await fs.mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), createWriteStream(destination, { mode: 0o600 }));
  const stat = await fs.stat(destination);
  return { size: stat.size, sha256: await sha256File(destination) };
}

async function exportStorage(service: SupabaseClient, dataDirectory: string, update: (patch: Partial<BackupRun>) => void) {
  const { data: buckets, error } = await service.storage.listBuckets();
  if (error) throw new Error("STORAGE_BUCKET_LIST_FAILED");
  const storageRoot = join(dataDirectory, "storage", "objects");
  const bucketManifest: BucketManifest[] = [];
  let totalObjects = 0;
  let totalBytes = 0;
  const captureStartedAt = new Date().toISOString();
  update({ stage: "فحص Buckets ونسخ محتوى Storage الفعلي", storage_buckets_total: buckets.length, storage_objects_total: 0, progress_percent: 42 });

  for (const bucket of buckets) {
    const objects: BucketManifest["objects"] = [];
    const queue: Array<{ path: string; depth: number }> = [{ path: "", depth: 0 }];
    while (queue.length) {
      const current = queue.shift()!;
      if (current.depth > 32) throw new Error("STORAGE_FOLDER_DEPTH_EXCEEDED");
      for (let offset = 0; ; offset += STORAGE_PAGE_SIZE) {
        const { data, error: listError } = await service.storage.from(bucket.name).list(current.path, {
          limit: STORAGE_PAGE_SIZE,
          offset,
          sortBy: { column: "name", order: "asc" },
        });
        if (listError) throw new Error("STORAGE_LIST_FAILED");
        const items = data ?? [];
        for (const item of items) {
          const objectPath = current.path ? `${current.path}/${item.name}` : item.name;
          if (item.id === null) {
            queue.push({ path: objectPath, depth: current.depth + 1 });
            continue;
          }
          const archivePath = ["storage", "objects", safeZipSegment(bucket.name), ...objectPath.split("/").map(safeZipSegment)].join("/");
          const filePath = join(dataDirectory, archivePath);
          const downloaded = await downloadStorageObject(bucket.name, objectPath, filePath);
          const declaredSizeRaw = (item.metadata as Record<string, unknown> | null)?.size;
          if (declaredSizeRaw !== undefined && declaredSizeRaw !== null) {
            const declaredSize = Number(declaredSizeRaw);
            if (Number.isFinite(declaredSize) && declaredSize >= 0 && declaredSize !== downloaded.size) throw new Error("STORAGE_SIZE_MISMATCH");
          }
          objects.push({
            path: objectPath,
            archive_path: archivePath,
            size: downloaded.size,
            sha256: downloaded.sha256,
            content_type: typeof (item.metadata as Record<string, unknown> | null)?.mimetype === "string" ? String((item.metadata as Record<string, unknown>).mimetype) : null,
          });
          totalObjects += 1;
          totalBytes += downloaded.size;
          update({
            stage: `نسخ ملف ${bucket.name}/${objectPath}`,
            storage_objects_total: totalObjects,
            progress_percent: Math.min(75, 42 + Math.round((totalObjects / (totalObjects + 20)) * 33)),
          });
        }
        if (items.length < STORAGE_PAGE_SIZE) break;
      }
    }
    bucketManifest.push({
      name: bucket.name,
      public: Boolean(bucket.public),
      file_size_limit: typeof bucket.file_size_limit === "number" ? bucket.file_size_limit : null,
      allowed_mime_types: Array.isArray(bucket.allowed_mime_types) ? bucket.allowed_mime_types : null,
      objects,
    });
  }
  return { buckets: bucketManifest, totalObjects, totalBytes, captureStartedAt, captureFinishedAt: new Date().toISOString() };
}

export async function createZip(sourceDirectory: string, archivePath: string): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const output = createWriteStream(archivePath, { mode: 0o600, flags: "w" });
    const archive = new ZipArchive({ zlib: { level: 6 }, forceZip64: true });
    output.once("close", resolvePromise);
    output.once("error", reject);
    archive.once("error", reject);
    archive.pipe(output);
    archive.directory(sourceDirectory, false);
    void archive.finalize().catch(reject);
  });
}

async function listFiles(root: string, directory = root): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await listFiles(root, path));
    else if (entry.isFile()) result.push(path.slice(root.length + 1).split("\\").join("/"));
    else throw new Error("BACKUP_UNSUPPORTED_FILESYSTEM_ENTRY");
  }
  return result;
}

async function projectRoot(): Promise<string> {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const candidates = [process.cwd(), resolve(moduleDirectory, "../.."), resolve(moduleDirectory, "..")];
  for (const candidate of candidates) {
    try {
      await fs.access(join(candidate, "supabase", "001_schema.sql"));
      return candidate;
    } catch { /* try next trusted project root */ }
    try {
      await fs.access(join(candidate, "dist", "backup-assets", "schema", "001_schema.sql"));
      return candidate;
    } catch { /* try next trusted project root */ }
  }
  throw new Error("BACKUP_ASSET_MISSING");
}

async function copyRequiredAsset(source: string, destination: string) {
  try { await fs.access(source); } catch { throw new Error("BACKUP_ASSET_MISSING"); }
  await fs.mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await fs.copyFile(source, destination);
  await fs.chmod(destination, 0o600);
}

async function addRestoreAssets(root: string, dataDirectory: string) {
  const output = join(dataDirectory, "restore-tool");
  const toolSource = [join(root, "dist", "backup-assets", "restore-tool", "restore-school-backup.mjs"), join(root, "scripts", "restore-tool", "restore-school-backup.mjs")];
  const packageSource = [join(root, "dist", "backup-assets", "restore-tool", "package.json"), join(root, "scripts", "restore-tool", "package.json")];
  const docsSource = [join(root, "dist", "backup-assets", "RESTORE_AR.md"), join(root, "docs", "SCHOOL_BACKUP_RESTORE_AR.md")];
  const findExisting = async (paths: string[]) => {
    for (const path of paths) { try { await fs.access(path); return path; } catch { /* continue */ } }
    throw new Error("BACKUP_ASSET_MISSING");
  };
  await copyRequiredAsset(await findExisting(toolSource), join(output, "restore-school-backup.mjs"));
  await copyRequiredAsset(await findExisting(packageSource), join(output, "package.json"));
  await copyRequiredAsset(await findExisting(docsSource), join(dataDirectory, "RESTORE_AR.md"));

  const caSource = [join(root, "server", "prod-ca-2021.crt"), join(root, "dist", "backup-assets", "certs", "prod-ca-2021.crt")];
  await copyRequiredAsset(await findExisting(caSource), join(output, "prod-ca-2021.crt"));

  const sourceSchemas = [join(root, "supabase"), join(root, "dist", "backup-assets", "schema")];
  const migrations = [
    ["001_schema.sql", "schema/001_schema.sql"],
    ["migrations/002_school_core.sql", "schema/migrations/002_school_core.sql"],
    ["migrations/003_three_roles_security.sql", "schema/migrations/003_three_roles_security.sql"],
    ["migrations/004_school_terms.sql", "schema/migrations/004_school_terms.sql"],
    ["migrations/006_period_classes_safety.sql", "schema/migrations/006_period_classes_safety.sql"],
    ["migrations/007_viewer_students_staff_only.sql", "schema/migrations/007_viewer_students_staff_only.sql"],
  ];
  for (const [source, destination] of migrations) {
    await copyRequiredAsset(await findExisting(sourceSchemas.map(schemaRoot => join(schemaRoot, source))), join(dataDirectory, destination));
  }
}

async function manifestFileList(dataDirectory: string) {
  const files: Array<{ path: string; size: number; sha256: string }> = [];
  for (const path of await listFiles(dataDirectory)) {
    if (path === "manifest.json") continue;
    const filePath = join(dataDirectory, path);
    const stat = await fs.stat(filePath);
    files.push({ path, size: stat.size, sha256: await sha256File(filePath) });
  }
  return files;
}

function projectFingerprint(value: string | undefined): string {
  if (!value) return "";
  try { return createHash("sha256").update(new URL(value).host.toLowerCase()).digest("hex").slice(0, 20); }
  catch { return ""; }
}

async function expireJob(job: BackupJob) {
  if (job.workDirectory) await fs.rm(job.workDirectory, { recursive: true, force: true }).catch(() => undefined);
  job.workDirectory = null;
  job.filePath = null;
  job.run.download_available = false;
}

function scheduleExpiry(job: BackupJob) {
  if (job.expiryTimer) clearTimeout(job.expiryTimer);
  job.expiryTimer = setTimeout(() => { void expireJob(job); }, DOWNLOAD_TTL_MS);
  job.expiryTimer.unref?.();
}

function trimHistory() {
  const completed = [...RUNS.values()].sort((a, b) => b.run.created_at.localeCompare(a.run.created_at));
  for (const job of completed.slice(MAX_HISTORY)) {
    if (job.run.id === ACTIVE_RUN_ID) continue;
    if (job.expiryTimer) clearTimeout(job.expiryTimer);
    void expireJob(job);
    RUNS.delete(job.run.id);
  }
}

async function runBackup(job: BackupJob, service: SupabaseClient, passphrase: Buffer | null) {
  const { id } = job.run;
  let plainZip: string | null = null;
  try {
    patchRun(id, { status: "running", stage: "تهيئة مساحة مؤقتة خاصة", started_at: new Date().toISOString(), progress_percent: 1 });
    job.workDirectory = await fs.mkdtemp(join(tmpdir(), "royalschool-backup-"));
    await fs.chmod(job.workDirectory, 0o700);
    const dataDirectory = join(job.workDirectory, "data");
    await fs.mkdir(dataDirectory, { recursive: true, mode: 0o700 });

    const update = (patch: Partial<BackupRun>) => patchRun(id, patch);
    const database = await exportPublicTables(join(dataDirectory, "database", "public"), update);
    patchRun(id, { stage: "تصدير بيانات الحسابات الأساسية فقط", progress_percent: 40 });
    const authUserCount = await exportAuthUsers(service, join(dataDirectory, "auth", "users.json"));
    const storage = await exportStorage(service, dataDirectory, update);
    patchRun(id, { stage: "إضافة ملفات الاستعادة والترحيلات", progress_percent: 76 });
    const root = await projectRoot();
    await addRestoreAssets(root, dataDirectory);

    const integrityFiles = await manifestFileList(dataDirectory);
    const manifest = {
      format: MANIFEST_FORMAT,
      created_at: job.run.created_at,
      source_project_fingerprint: projectFingerprint(process.env.SUPABASE_URL),
      database_snapshot: "PostgreSQL REPEATABLE READ READ ONLY transaction; public school/application tables excluding backup/Drive integration tables",
      database: {
        schema: "public",
        table_count: database.tables.length,
        row_count: database.rowsTotal,
        restore_order: database.restoreOrder,
        tables: database.tables,
      },
      auth_users: {
        count: authUserCount,
        file: "auth/users.json",
        fields: ["id", "email", "phone", "created_at", "updated_at", "email_confirmed_at", "phone_confirmed_at", "last_sign_in_at"],
        notes: ["Basic account identifiers only; no password hashes, passwords, identities, sessions, access tokens, refresh tokens, MFA factors, or app secrets."],
      },
      storage: {
        bucket_count: storage.buckets.length,
        object_count: storage.totalObjects,
        bytes: storage.totalBytes,
        capture_started_at: storage.captureStartedAt,
        capture_finished_at: storage.captureFinishedAt,
        buckets: storage.buckets,
      },
      integrity: { algorithm: "SHA-256", files: integrityFiles },
      encrypted: job.run.encrypted,
      excluded: ["passwords and password hashes", "Auth identities and session records", "Auth access/refresh tokens", "Supabase/Google secrets", "private environment files", "school_backup_* and school_drive_* integration tables"],
      restore: {
        tool: "restore-tool/restore-school-backup.mjs",
        instructions: "RESTORE_AR.md",
        schema_migrations: ["schema/001_schema.sql", "schema/migrations/002_school_core.sql", "schema/migrations/003_three_roles_security.sql", "schema/migrations/004_school_terms.sql", "schema/migrations/006_period_classes_safety.sql", "schema/migrations/007_viewer_students_staff_only.sql"],
        notes: ["Apply matching migrations to a separate target project before running the restore tool.", "Auth accounts are recreated without passwords; each person must set a new password.", "The source-project fingerprint is used to block restoring this archive into its original project by default."],
      },
      notes: ["Public database tables are captured in a single repeatable-read, read-only snapshot.", "Storage objects are downloaded sequentially after the database snapshot; PostgreSQL and Storage do not share a cross-service atomic snapshot.", "The archive contains application data and migrations; it is not a copy of passwords or Supabase platform configuration."],
    };
    await fs.writeFile(join(dataDirectory, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });

    patchRun(id, { stage: "ضغط ملف ZIP والتحقق من الحجم والبصمة", progress_percent: 82 });
    plainZip = join(job.workDirectory, `royalschool-backup-${id}.zip`);
    await createZip(dataDirectory, plainZip);
    await fs.rm(dataDirectory, { recursive: true, force: true });

    let archivePath = plainZip;
    if (passphrase) {
      patchRun(id, { stage: "تشفير ZIP بكلمة مرور المدير", progress_percent: 93 });
      archivePath = `${plainZip}.enc`;
      await encryptBackupFile(plainZip, archivePath, passphrase);
      await fs.rm(plainZip, { force: true });
      plainZip = null;
    }

    const stat = await fs.stat(archivePath);
    if (stat.size <= 0) throw new Error("ARCHIVE_EMPTY");
    const hash = await sha256File(archivePath);
    const fileName = `royalschool-backup-${job.run.created_at.replace(/[:.]/g, "-")}${job.run.encrypted ? ".zip.enc" : ".zip"}`;
    job.filePath = archivePath;
    patchRun(id, {
      status: "completed",
      stage: "اكتمل التصدير ويمكن تنزيل النسخة الآن",
      progress_percent: 100,
      tables_total: database.tables.length,
      tables_completed: database.tables.length,
      rows_total: database.rowsTotal,
      storage_buckets_total: storage.buckets.length,
      storage_objects_total: storage.totalObjects,
      file_name: fileName,
      archive_bytes: stat.size,
      archive_sha256: hash,
      finished_at: new Date().toISOString(),
      error_message: null,
      download_available: true,
    });
    scheduleExpiry(job);
    trimHistory();
  } catch (error) {
    const diagnosis = diagnoseBackupFailure(error, job.run.stage);
    const details = errorFields(error);
    patchRun(id, {
      status: "failed",
      stage: "فشلت النسخة",
      error_message: `${diagnosis.message} (مرحلة الفشل: ${diagnosis.stage}${diagnosis.code === "UNKNOWN" ? "" : `؛ الرمز ${diagnosis.code}`})`,
      finished_at: new Date().toISOString(),
      download_available: false,
    });
    const safeNativeCode = /^[A-Za-z0-9_:-]{1,40}$/.test(details.code) ? details.code : null;
    console.error("[school-backup] run failed", { runId: id, code: diagnosis.code, stage: diagnosis.stage, errorName: details.name, nativeCode: safeNativeCode });
    if (job.workDirectory) await fs.rm(job.workDirectory, { recursive: true, force: true }).catch(() => undefined);
    job.workDirectory = null;
    job.filePath = null;
  } finally {
    if (plainZip && passphrase) await fs.rm(plainZip, { force: true }).catch(() => undefined);
    passphrase?.fill(0);
    if (ACTIVE_RUN_ID === id) ACTIVE_RUN_ID = null;
  }
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function registerSchoolBackupRoutes(app: Express) {
  app.get("/api/admin/backups/status", async (req, res) => {
    const access = await requireGeneralManager(req, res);
    if (!access) return;
    noStore(res);
    const runs = [...RUNS.values()]
      .sort((a, b) => b.run.created_at.localeCompare(a.run.created_at))
      .slice(0, MAX_HISTORY)
      .map(publicRun);
    res.json({ runs, storage: "temporary-server-memory" });
  });

  app.post("/api/admin/backups/run", async (req: Request, res: Response) => {
    const access = await requireGeneralManager(req, res);
    if (!access) return;
    if (!process.env.SUPABASE_DB_URL?.trim()) {
      jsonReplyError(res, 503, "أضف SUPABASE_DB_URL إلى أسرار الخادم فقط قبل إنشاء النسخة.");
      return;
    }
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      jsonReplyError(res, 503, "إعداد Supabase الخادمي غير مكتمل؛ لم تبدأ النسخة.");
      return;
    }
    if (ACTIVE_RUN_ID) {
      jsonReplyError(res, 409, "توجد نسخة احتياطية قيد التنفيذ بالفعل.");
      return;
    }

    const encrypt = req.body?.encrypt === true;
    const rawPassphrase = req.body?.passphrase;
    let passphrase: Buffer | null = null;
    if (encrypt) {
      if (typeof rawPassphrase !== "string" || [...rawPassphrase].length < 12 || Buffer.byteLength(rawPassphrase, "utf8") > 1024) {
        jsonReplyError(res, 400, "للتشفير، أدخل كلمة مرور بطول 12 محرفًا على الأقل ولا تتجاوز 1024 بايت.");
        return;
      }
      passphrase = Buffer.from(rawPassphrase, "utf8");
    } else if (rawPassphrase !== undefined && rawPassphrase !== "") {
      jsonReplyError(res, 400, "احذف كلمة المرور أو فعّل خيار تشفير النسخة.");
      return;
    }
    if (req.body && typeof req.body === "object") delete req.body.passphrase;

    const now = new Date().toISOString();
    const id = randomUUID();
    const job: BackupJob = {
      run: {
        id,
        status: "queued",
        stage: "في قائمة الانتظار",
        progress_percent: 0,
        tables_total: 0,
        tables_completed: 0,
        rows_total: 0,
        storage_buckets_total: 0,
        storage_objects_total: 0,
        file_name: null,
        archive_bytes: null,
        archive_sha256: null,
        error_message: null,
        created_at: now,
        started_at: null,
        finished_at: null,
        encrypted: encrypt,
        download_available: false,
      },
      workDirectory: null,
      filePath: null,
      expiryTimer: null,
    };
    RUNS.set(id, job);
    ACTIVE_RUN_ID = id;
    void runBackup(job, access.clients.serviceClient, passphrase);
    noStore(res);
    res.status(202).json({ id, status: "queued" });
  });

  app.get("/api/admin/backups/:id/download", async (req: Request, res: Response) => {
    const access = await requireGeneralManager(req, res);
    if (!access) return;
    const id = String(req.params.id ?? "");
    if (!validUuid(id)) {
      jsonReplyError(res, 400, "معرّف النسخة غير صالح.");
      return;
    }
    const job = RUNS.get(id);
    if (!job || job.run.status !== "completed" || !job.filePath) {
      jsonReplyError(res, 404, "ملف النسخة غير متاح أو انتهت مدة حفظه المؤقتة؛ أنشئ نسخة جديدة.");
      return;
    }
    try {
      const stat = await fs.stat(job.filePath);
      noStore(res);
      res.setHeader("Content-Type", job.run.encrypted ? "application/octet-stream" : "application/zip");
      res.setHeader("Content-Length", String(stat.size));
      res.setHeader("Content-Disposition", `attachment; filename=\"${job.run.file_name ?? "royalschool-backup.zip"}\"`);
      await pipeline(createReadStream(job.filePath), res);
    } catch {
      if (!res.headersSent) jsonReplyError(res, 503, "تعذر تنزيل ملف النسخة؛ أعد إنشاءها.");
      else res.destroy();
    }
  });
}
