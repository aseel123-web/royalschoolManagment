import { createHash, X509Certificate } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { createClient } from "@supabase/supabase-js";

const FORMAT = "royalschool-data-backup-v2";
const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const BYTEA_MARKER = "__royal_school_backup_bytea_v1";

async function loadSupabaseCa() {
  const configuredPath = process.env.SUPABASE_DB_CA_PATH?.trim();
  const candidates = configuredPath
    ? [resolve(configuredPath)]
    : [
        resolve(scriptDirectory, "prod-ca-2021.crt"),
        resolve(scriptDirectory, "../../server/prod-ca-2021.crt"),
        resolve(process.cwd(), "server/prod-ca-2021.crt"),
      ];
  for (const path of candidates) {
    let contents;
    try { contents = await readFile(path, "utf8"); }
    catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    try {
      const certificate = new X509Certificate(contents);
      if (!certificate.ca || certificate.subject !== certificate.issuer || Date.parse(certificate.validTo) < Date.now()) {
        throw new Error("invalid CA certificate properties");
      }
    } catch {
      throw new Error("ملف SUPABASE_DB_CA_PATH ليس شهادة CA جذرية صالحة وغير منتهية.");
    }
    return contents;
  }
  throw new Error("شهادة CA الرسمية غير موجودة. أضف prod-ca-2021.crt بجانب أداة الاستعادة أو ضمن server/ أو عيّن SUPABASE_DB_CA_PATH.");
}

function assertNoSslConnectionStringOverrides(connectionString) {
  let url;
  try { url = new URL(connectionString.trim()); } catch { throw new Error("صيغة SUPABASE_DB_URL غير صالحة."); }
  const sslOptions = new Set(["sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword"]);
  for (const key of url.searchParams.keys()) {
    if (sslOptions.has(key.toLowerCase())) throw new Error("احذف خيارات SSL من SUPABASE_DB_URL؛ تستخدم أداة الاستعادة CA المضبوطة مع التحقق من المضيف.");
  }
}

function parseArgs(argv) {
  const options = { backupDir: resolve(scriptDirectory, ".."), apply: false, overwriteStorage: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--apply") options.apply = true;
    else if (value === "--overwrite-storage") options.overwriteStorage = true;
    else if (value === "--backup-dir" && argv[index + 1]) options.backupDir = resolve(argv[++index]);
    else throw new Error(`وسيط غير معروف: ${value}`);
  }
  return options;
}

function safeRelativePath(root, relativePath) {
  if (typeof relativePath !== "string" || !relativePath || isAbsolute(relativePath)) throw new Error("مسار ملف غير صالح داخل manifest.");
  const target = resolve(root, relativePath);
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(rel)) {
    throw new Error("رفض مسار يتجاوز مجلد النسخة الاحتياطية.");
  }
  return target;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function hashFile(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function countLines(filePath) {
  let count = 0;
  const lines = createInterface({ input: createReadStream(filePath), crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) count += 1;
  return count;
}

function validateManifest(manifest) {
  if (!manifest || manifest.format !== FORMAT || !Array.isArray(manifest.database?.tables) || !Array.isArray(manifest.integrity?.files)) {
    throw new Error("صيغة النسخة غير مدعومة أو manifest غير مكتمل.");
  }
  const tableNames = new Set();
  for (const table of manifest.database.tables) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table.name) || tableNames.has(table.name) || !Array.isArray(table.columns) || !Array.isArray(table.foreign_keys)) {
      throw new Error("تعريف جدول غير صالح في manifest.");
    }
    tableNames.add(table.name);
    if (typeof table.file !== "string" || !table.file.startsWith("database/public/")) throw new Error(`مسار بيانات غير صالح للجدول ${table.name}.`);
  }
  for (const file of manifest.integrity.files) {
    if (typeof file.path !== "string" || typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0) {
      throw new Error("مدخل بصمة ملف غير صالح في manifest.");
    }
  }
  for (const bucket of manifest.storage?.buckets ?? []) {
    if (!bucket || typeof bucket.name !== "string" || !Array.isArray(bucket.objects)) throw new Error("تعريف Storage bucket غير صالح.");
    for (const object of bucket.objects) {
      if (typeof object.path !== "string" || typeof object.archive_path !== "string" || !/^[a-f0-9]{64}$/i.test(object.sha256) || !Number.isSafeInteger(object.size)) {
        throw new Error(`تعريف ملف Storage غير صالح في bucket ${bucket.name}.`);
      }
    }
  }
}

async function verifyArchive(backupDir, manifest) {
  const integrity = new Map(manifest.integrity.files.map(file => [file.path, file]));
  const expected = new Set();
  for (const table of manifest.database.tables) expected.add(table.file);
  if (manifest.auth_users?.file) expected.add(manifest.auth_users.file);
  for (const file of manifest.integrity.files) expected.add(file.path);
  for (const bucket of manifest.storage?.buckets ?? []) {
    for (const object of bucket.objects) {
      const entry = { path: object.archive_path, size: object.size, sha256: object.sha256 };
      const previous = integrity.get(object.archive_path);
      if (previous && (previous.sha256 !== entry.sha256 || previous.size !== entry.size)) throw new Error(`تعارض بصمة ملف Storage: ${object.archive_path}`);
      integrity.set(object.archive_path, entry);
      expected.add(object.archive_path);
    }
  }

  for (const path of expected) {
    const entry = integrity.get(path);
    if (!entry) throw new Error(`لا توجد بصمة تحقق للملف ${path}.`);
    const filePath = safeRelativePath(backupDir, path);
    await access(filePath);
    const stat = await (await import("node:fs/promises")).stat(filePath);
    if (stat.size !== entry.size || await hashFile(filePath) !== entry.sha256) throw new Error(`فشل التحقق من سلامة الملف ${path}.`);
  }

  for (const table of manifest.database.tables) {
    const actualRows = await countLines(safeRelativePath(backupDir, table.file));
    if (actualRows !== table.rows) throw new Error(`عدد صفوف جدول ${table.name} لا يطابق manifest.`);
  }
  if (manifest.auth_users?.file) {
    const users = JSON.parse(await readFile(safeRelativePath(backupDir, manifest.auth_users.file), "utf8"));
    if (!Array.isArray(users) || users.length !== manifest.auth_users.count) throw new Error("عدد الحسابات الأساسية لا يطابق manifest.");
  }
}

function orderTables(tables) {
  const byName = new Map(tables.map(table => [table.name, table]));
  const remaining = new Set(byName.keys());
  const order = [];
  while (remaining.size) {
    const ready = [...remaining].filter(name => {
      const table = byName.get(name);
      return table.foreign_keys.every(fk => fk.referenced_schema !== "public" || fk.deferrable || !byName.has(fk.referenced_table) || !remaining.has(fk.referenced_table));
    }).sort();
    if (!ready.length) throw new Error("تحتوي العلاقات على دورة غير قابلة للتأجيل؛ أوقف الاستعادة قبل الكتابة.");
    for (const name of ready) {
      order.push(name);
      remaining.delete(name);
    }
  }
  return order.map(name => byName.get(name));
}

function quoteIdentifier(value) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) throw new Error("اسم SQL غير صالح في manifest.");
  return `"${value.replaceAll('"', '""')}"`;
}

function deserialize(value) {
  if (Array.isArray(value)) return value.map(deserialize);
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0][0] === BYTEA_MARKER && typeof entries[0][1] === "string") return Buffer.from(entries[0][1], "base64");
    return Object.fromEntries(entries.map(([key, child]) => [key, deserialize(child)]));
  }
  return value;
}

function remapUserIds(table, row, idMap) {
  const mapped = { ...row };
  for (const foreignKey of table.foreign_keys) {
    if (!((foreignKey.referenced_schema === "auth" && foreignKey.referenced_table === "users") ||
      (foreignKey.referenced_schema === "public" && foreignKey.referenced_table === "profiles"))) continue;
    for (const column of foreignKey.columns) {
      if (typeof mapped[column] === "string" && idMap.has(mapped[column])) mapped[column] = idMap.get(mapped[column]);
    }
  }
  return mapped;
}

async function readAccounts(backupDir, manifest) {
  if (!manifest.auth_users?.file) return [];
  const accounts = JSON.parse(await readFile(safeRelativePath(backupDir, manifest.auth_users.file), "utf8"));
  const allowed = new Set(["id", "email", "phone", "created_at", "updated_at", "email_confirmed_at", "phone_confirmed_at", "last_sign_in_at"]);
  for (const account of accounts) {
    if (!account || typeof account.id !== "string" || Object.keys(account).some(key => !allowed.has(key))) throw new Error("بيانات الحسابات الأساسية غير صالحة أو تتضمن حقولًا غير مسموحة.");
    if (!account.email && !account.phone) throw new Error(`الحساب ${account.id} لا يملك بريدًا أو هاتفًا ولا يمكن إعادة إنشائه بأمان.`);
  }
  return accounts;
}

async function listAllAuthUsers(service) {
  const users = [];
  for (let page = 1; page <= 100; page += 1) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("تعذر قراءة حسابات المشروع الهدف.");
    users.push(...data.users);
    if (data.users.length < 1000) return users;
  }
  throw new Error("تجاوز عدد حسابات المشروع الهدف الحد الآمن للمعالجة.");
}

async function ensureTargetSchema(client, tables) {
  const tableColumns = new Map();
  for (const table of tables) {
    const result = await client.query(
      "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
      [table.name],
    );
    if (!result.rows.length) throw new Error(`جدول public.${table.name} غير موجود. طبّق migrations المطابقة قبل الاستعادة.`);
    const actual = new Map(result.rows.map(row => [row.column_name, row.data_type]));
    const insertable = table.columns.filter(column => column.generated !== "ALWAYS");
    for (const column of insertable) {
      if (!actual.has(column.name)) throw new Error(`العمود public.${table.name}.${column.name} غير موجود في المشروع الهدف.`);
      if (actual.get(column.name) !== column.data_type) throw new Error(`نوع العمود public.${table.name}.${column.name} لا يطابق نسخة المخطط.`);
    }
    tableColumns.set(table.name, actual);
  }
  return tableColumns;
}

async function createOrMatchAccounts(service, accounts, createdIds) {
  const targetUsers = await listAllAuthUsers(service);
  const byEmail = new Map(targetUsers.filter(user => user.email).map(user => [user.email.toLowerCase(), user]));
  const byPhone = new Map(targetUsers.filter(user => user.phone).map(user => [user.phone, user]));
  const idMap = new Map();
  for (const account of accounts) {
    const byEmailUser = account.email ? byEmail.get(account.email.toLowerCase()) : undefined;
    const byPhoneUser = account.phone ? byPhone.get(account.phone) : undefined;
    if (byEmailUser && byPhoneUser && byEmailUser.id !== byPhoneUser.id) throw new Error("البريد والهاتف في حساب مؤرشف يطابقان حسابين مختلفين في المشروع الهدف.");
    const existing = byEmailUser ?? byPhoneUser;
    if (existing) {
      idMap.set(account.id, existing.id);
      continue;
    }

    const { data, error } = await service.auth.admin.createUser({
      ...(account.email ? { email: account.email, email_confirm: Boolean(account.email_confirmed_at) } : {}),
      ...(account.phone ? { phone: account.phone, phone_confirm: Boolean(account.phone_confirmed_at) } : {}),
      user_metadata: {},
    });
    if (error || !data.user) throw new Error(`تعذر إنشاء حساب أساسي للبريد ${account.email ?? "غير متوفر"}. لم تُضف كلمة مرور أو رمز جلسة.`);
    idMap.set(account.id, data.user.id);
    createdIds.push(data.user.id);
    if (data.user.email) byEmail.set(data.user.email.toLowerCase(), data.user);
    if (data.user.phone) byPhone.set(data.user.phone, data.user);
  }
  return idMap;
}

async function importTable(client, backupDir, table, idMap) {
  const columns = table.columns.filter(column => column.generated !== "ALWAYS").map(column => column.name);
  if (!columns.length) return 0;
  const quotedTable = `public.${quoteIdentifier(table.name)}`;
  const quotedColumns = columns.map(quoteIdentifier).join(", ");
  const alwaysIdentity = table.columns.some(column => column.identity_generation === "ALWAYS");
  const identityClause = alwaysIdentity ? " OVERRIDING SYSTEM VALUE" : "";
  const insertHead = `INSERT INTO ${quotedTable} (${quotedColumns})${identityClause} VALUES `;
  const batchSize = 100;
  let batch = [];
  let inserted = 0;
  const lines = createInterface({ input: createReadStream(safeRelativePath(backupDir, table.file)), crlfDelay: Infinity });

  const flush = async () => {
    if (!batch.length) return;
    const parameters = [];
    const valueTuples = batch.map(row => {
      const deserialized = deserialize(row);
      const mapped = remapUserIds(table, deserialized, idMap);
      const placeholders = columns.map(column => {
        parameters.push(mapped[column] ?? null);
        return `$${parameters.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    const result = await client.query(`${insertHead}${valueTuples.join(", ")} ON CONFLICT DO NOTHING`, parameters);
    inserted += result.rowCount ?? 0;
    batch = [];
  };

  for await (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`صف JSON تالف في جدول ${table.name}.`); }
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`صف غير صالح في جدول ${table.name}.`);
    batch.push(row);
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  return inserted;
}

async function resetSequences(client, tables) {
  for (const table of tables) {
    const columns = table.columns.filter(column => column.sequence_backed || column.identity_generation);
    for (const column of columns) {
      const { rows } = await client.query("SELECT pg_get_serial_sequence($1, $2) AS sequence_name", [`public.${table.name}`, column.name]);
      const sequenceName = rows[0]?.sequence_name;
      if (!sequenceName) continue;
      const max = await client.query(`SELECT MAX(${quoteIdentifier(column.name)}) AS max_value FROM public.${quoteIdentifier(table.name)}`);
      const maxValue = max.rows[0]?.max_value;
      await client.query("SELECT setval($1::regclass, COALESCE($2::bigint, 1), $2 IS NOT NULL)", [sequenceName, maxValue ?? null]);
    }
  }
}

async function restoreDatabase(client, backupDir, manifest, idMap) {
  const ordered = orderTables(manifest.database.tables);
  await client.query("BEGIN");
  try {
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    const results = [];
    for (const table of ordered) {
      const inserted = await importTable(client, backupDir, table, idMap);
      results.push({ table: table.name, inserted, source_rows: table.rows });
    }
    await resetSequences(client, ordered);
    await client.query("COMMIT");
    return results;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

function isObjectMissing(error) {
  const status = Number(error?.statusCode ?? error?.status ?? 0);
  return status === 404 || /object not found|not found|does not exist/i.test(String(error?.message ?? ""));
}

async function restoreStorage(service, backupDir, manifest, overwriteStorage) {
  const storage = service.storage;
  const { data: existingBuckets, error: listError } = await storage.listBuckets();
  if (listError) throw new Error("تعذر قراءة Buckets في المشروع الهدف.");
  const bucketMap = new Map((existingBuckets ?? []).map(bucket => [bucket.name, bucket]));
  let restored = 0;
  let skipped = 0;

  for (const bucket of manifest.storage?.buckets ?? []) {
    let targetBucket = bucketMap.get(bucket.name);
    if (!targetBucket) {
      const options = { public: Boolean(bucket.public) };
      if (bucket.file_size_limit != null) options.fileSizeLimit = bucket.file_size_limit;
      if (bucket.allowed_mime_types != null) options.allowedMimeTypes = bucket.allowed_mime_types;
      const { error } = await storage.createBucket(bucket.name, options);
      if (error) throw new Error(`تعذر إنشاء Storage bucket: ${bucket.name}.`);
      targetBucket = { name: bucket.name, public: Boolean(bucket.public) };
      bucketMap.set(bucket.name, targetBucket);
    } else if (Boolean(targetBucket.public) !== Boolean(bucket.public)) {
      throw new Error(`إعداد الخصوصية لـ bucket ${bucket.name} مختلف؛ لم يُعدّل الإعداد تلقائيًا.`);
    }

    for (const object of bucket.objects) {
      const filePath = safeRelativePath(backupDir, object.archive_path);
      const local = await readFile(filePath);
      if (local.length !== object.size || sha256(local) !== object.sha256) throw new Error(`فشل تحقق ملف Storage قبل رفعه: ${object.archive_path}.`);
      const target = storage.from(bucket.name);
      const { data: existing, error: existingError } = await target.download(object.path);
      if (!existingError && existing) {
        const existingBuffer = Buffer.from(await existing.arrayBuffer());
        if (sha256(existingBuffer) === object.sha256) { skipped += 1; continue; }
        if (!overwriteStorage) throw new Error(`يوجد ملف مختلف في ${bucket.name}/${object.path}. أعد التشغيل بخيار --overwrite-storage بعد مراجعة الهدف.`);
      } else if (!isObjectMissing(existingError)) {
        throw new Error(`تعذر التحقق من وجود الملف ${bucket.name}/${object.path} في المشروع الهدف.`);
      }
      const { error: uploadError } = await target.upload(object.path, local, {
        contentType: object.content_type || "application/octet-stream",
        upsert: Boolean(overwriteStorage),
      });
      if (uploadError) throw new Error(`تعذر رفع ملف Storage: ${bucket.name}/${object.path}.`);
      restored += 1;
    }
  }
  return { restored, skipped };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const backupDir = resolve(options.backupDir);
  const manifestPath = safeRelativePath(backupDir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  validateManifest(manifest);
  await verifyArchive(backupDir, manifest);
  const accounts = await readAccounts(backupDir, manifest);
  const ordered = orderTables(manifest.database.tables);

  console.log(`نسخة Royal School سليمة: ${manifest.created_at}`);
  console.log(`الجداول: ${manifest.database.table_count} · الصفوف: ${manifest.database.row_count} · حسابات أساسية: ${accounts.length}`);
  console.log(`Buckets: ${manifest.storage?.bucket_count ?? 0} · ملفات Storage: ${manifest.storage?.object_count ?? 0}`);
  console.log(`ترتيب الاستعادة يحترم المفاتيح الخارجية: ${ordered.join(" → ") || "لا توجد جداول"}`);

  if (!options.apply) {
    console.log("لم تُجرَ أي كتابة. للمراجعة الفعلية بعد تجهيز مشروع اختبار منفصل، شغّل: node restore-school-backup.mjs --backup-dir .. --apply");
    return;
  }

  const databaseUrl = process.env.SUPABASE_DB_URL;
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!databaseUrl || !supabaseUrl || !serviceRoleKey) throw new Error("يلزم تعيين SUPABASE_DB_URL وSUPABASE_URL وSUPABASE_SERVICE_ROLE_KEY في جلسة الاستعادة المحلية فقط.");
  assertNoSslConnectionStringOverrides(databaseUrl);
  const ca = await loadSupabaseCa();
  const targetFingerprint = sha256(Buffer.from(new URL(supabaseUrl).host.toLowerCase())).slice(0, 20);
  if (targetFingerprint === manifest.source_project_fingerprint) throw new Error("رفض الاستعادة إلى مشروع Supabase المصدر. اختر مشروع اختبار منفصلًا.");

  const client = new Client({ connectionString: databaseUrl, ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 15000, query_timeout: 120000 });
  const service = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const createdAccountIds = [];
  let databaseCommitted = false;
  try {
    await client.connect();
    await ensureTargetSchema(client, manifest.database.tables);
    const idMap = await createOrMatchAccounts(service, accounts, createdAccountIds);

    const tableResults = await restoreDatabase(client, backupDir, manifest, idMap);
    databaseCommitted = true;
    const storageResults = await restoreStorage(service, backupDir, manifest, options.overwriteStorage);
    console.log(`اكتملت الاستعادة: ${tableResults.reduce((sum, item) => sum + item.inserted, 0)} صف جديد؛ ${storageResults.restored} ملف مرفوع و${storageResults.skipped} ملف مطابق مسبقًا.`);
    console.log("الحسابات أُعيد إنشاؤها دون كلمات مرور أو جلسات؛ يجب تعيين كلمات مرور جديدة لكل مستخدم عبر استعادة كلمة المرور الآمنة.");
  } catch (error) {
    if (!databaseCommitted) {
      for (const id of createdAccountIds.reverse()) await service.auth.admin.deleteUser(id).catch(() => undefined);
    }
    if (databaseCommitted) console.error("اكتملت الجداول ولكن فشل جزء لاحق من ملفات Storage. أعد تشغيل الاستعادة بعد معالجة السبب؛ الجداول ستتجاوز السجلات الموجودة ولن تُحذف بيانات.");
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch(error => {
  const message = error instanceof Error ? error.message : "خطأ غير معروف.";
  console.error(`فشلت الاستعادة: ${message}`);
  process.exitCode = 1;
});
