import { createDecipheriv, scrypt as scryptCallback } from "node:crypto";
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import { pipeline } from "node:stream/promises";
import { basename, dirname, resolve } from "node:path";
import { createInterface } from "node:readline";

const MAGIC = Buffer.from("RSBKENC1", "ascii");
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES;
const KEY_BYTES = 32;
const OPTIONS = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function deriveKey(password, salt) {
  return new Promise((resolvePromise, reject) => {
    scryptCallback(password, salt, KEY_BYTES, OPTIONS, (error, key) => error ? reject(error) : resolvePromise(key));
  });
}

async function hiddenPassword(prompt) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new Error("شغّل الأداة في طرفية تفاعلية حتى لا تُمرر كلمة المرور كوسيط أو تُحفظ في سجل الأوامر.");
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolvePromise, reject) => {
    let value = "";
    const onData = data => {
      const char = data.toString("utf8");
      if (char === "\u0003") {
        process.stdin.removeListener("data", onData);
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write("\n");
        reject(new Error("أُلغيت العملية."));
      } else if (char === "\r" || char === "\n") {
        process.stdin.removeListener("data", onData);
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write("\n");
        resolvePromise(Buffer.from(value, "utf8"));
        value = "";
      } else if (char === "\u007f" || char === "\b") {
        value = value.slice(0, -1);
      } else if (char >= " ") {
        value += char;
      }
    };
    process.stdin.on("data", onData);
  });
}

function getArgument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const inputPath = resolve(getArgument("--input") ?? "");
  const outputArgument = getArgument("--output");
  if (!getArgument("--input") || !outputArgument) throw new Error("الاستخدام: node decrypt-school-backup.mjs --input backup.zip.enc --output backup.zip");
  const outputPath = resolve(outputArgument);
  if (inputPath === outputPath) throw new Error("يجب أن يكون ملف الإخراج مختلفًا عن الملف المشفر.");

  const handle = await fs.open(inputPath, "r");
  let password;
  let key;
  try {
    const stat = await handle.stat();
    if (stat.size < HEADER_BYTES + TAG_BYTES) throw new Error("الملف المشفر غير صالح أو غير مكتمل.");
    const header = Buffer.alloc(HEADER_BYTES);
    const head = await handle.read(header, 0, HEADER_BYTES, 0);
    if (head.bytesRead !== HEADER_BYTES || !header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("صيغة الملف المشفر غير معروفة.");
    const tag = Buffer.alloc(TAG_BYTES);
    const tail = await handle.read(tag, 0, TAG_BYTES, stat.size - TAG_BYTES);
    if (tail.bytesRead !== TAG_BYTES) throw new Error("ملف النسخة المشفر ناقص.");

    password = await hiddenPassword("أدخل كلمة مرور النسخة (لن تظهر أثناء الكتابة): ");
    const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES);
    const iv = header.subarray(MAGIC.length + SALT_BYTES, HEADER_BYTES);
    key = await deriveKey(password, salt);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    await pipeline(
      createReadStream(inputPath, { start: HEADER_BYTES, end: stat.size - TAG_BYTES - 1 }),
      decipher,
      createWriteStream(outputPath, { flags: "wx", mode: 0o600 }),
    );
    console.log(`فُك تشفير النسخة بنجاح إلى ${basename(outputPath)}. افتح ملف ZIP أو استخرجه قبل الاستعادة.`);
  } catch (error) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    if (error instanceof Error && error.message.includes("Unsupported state or unable to authenticate data")) {
      throw new Error("كلمة المرور غير صحيحة أو ملف النسخة عُدّل.");
    }
    throw error;
  } finally {
    key?.fill(0);
    password?.fill(0);
    await handle.close();
  }
}

main().catch(error => {
  console.error(`فشل فك التشفير: ${error instanceof Error ? error.message : "خطأ غير معروف."}`);
  process.exitCode = 1;
});
