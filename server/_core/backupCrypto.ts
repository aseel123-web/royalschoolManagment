import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCallback } from "node:crypto";
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import { pipeline } from "node:stream/promises";

const MAGIC = Buffer.from("RSBKENC1", "ascii");
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES;
const KEY_BYTES = 32;
const SCRYPT_OPTIONS = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function deriveKey(passphrase: Buffer, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(passphrase, salt, KEY_BYTES, SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(key as Buffer);
    });
  });
}

function validatePassphrase(passphrase: Buffer) {
  if (passphrase.length < 12 || passphrase.length > 1024) {
    throw new Error("BACKUP_PASSPHRASE_INVALID");
  }
}

export async function encryptBackupFile(inputPath: string, outputPath: string, passphrase: Buffer): Promise<void> {
  validatePassphrase(passphrase);
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const header = Buffer.concat([MAGIC, salt, iv]);
  const key = await deriveKey(passphrase, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);

  try {
    await fs.writeFile(outputPath, header, { mode: 0o600, flag: "w" });
    await pipeline(createReadStream(inputPath), cipher, createWriteStream(outputPath, { flags: "a", mode: 0o600 }));
    await fs.appendFile(outputPath, cipher.getAuthTag(), { mode: 0o600 });
  } catch (error) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    key.fill(0);
  }
}

export async function decryptBackupFile(inputPath: string, outputPath: string, passphrase: Buffer): Promise<void> {
  validatePassphrase(passphrase);
  const handle = await fs.open(inputPath, "r");
  let key: Buffer | null = null;
  try {
    const stat = await handle.stat();
    if (stat.size < HEADER_BYTES + TAG_BYTES) throw new Error("BACKUP_ENCRYPTED_FILE_INVALID");

    const header = Buffer.alloc(HEADER_BYTES);
    const headerRead = await handle.read(header, 0, HEADER_BYTES, 0);
    if (headerRead.bytesRead !== HEADER_BYTES || !header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error("BACKUP_ENCRYPTED_FILE_INVALID");
    }

    const tag = Buffer.alloc(TAG_BYTES);
    const tagRead = await handle.read(tag, 0, TAG_BYTES, stat.size - TAG_BYTES);
    if (tagRead.bytesRead !== TAG_BYTES) throw new Error("BACKUP_ENCRYPTED_FILE_INVALID");

    const saltStart = MAGIC.length;
    const salt = header.subarray(saltStart, saltStart + SALT_BYTES);
    const iv = header.subarray(saltStart + SALT_BYTES, HEADER_BYTES);
    key = await deriveKey(passphrase, salt);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);

    await pipeline(
      createReadStream(inputPath, { start: HEADER_BYTES, end: stat.size - TAG_BYTES - 1 }),
      decipher,
      createWriteStream(outputPath, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    if (error instanceof Error && error.message.includes("Unsupported state or unable to authenticate data")) {
      throw new Error("BACKUP_PASSWORD_OR_TAMPERED");
    }
    throw error;
  } finally {
    key?.fill(0);
    await handle.close();
  }
}
