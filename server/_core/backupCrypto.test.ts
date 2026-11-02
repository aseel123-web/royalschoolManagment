import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decryptBackupFile, encryptBackupFile } from "./backupCrypto";

describe("optional encrypted school backups", () => {
  it("round-trips an archive payload using AES-GCM and a password-derived key", async () => {
    const directory = await mkdtemp(join(tmpdir(), "royalschool-crypto-test-"));
    try {
      const input = join(directory, "input.zip");
      const encrypted = join(directory, "backup.zip.enc");
      const decrypted = join(directory, "restored.zip");
      const payload = Buffer.from("PK\u0003\u0004 royal school test archive\n", "utf8");
      await writeFile(input, payload);
      await encryptBackupFile(input, encrypted, Buffer.from("Correct horse battery staple 42", "utf8"));
      expect(await readFile(encrypted)).not.toEqual(payload);
      await decryptBackupFile(encrypted, decrypted, Buffer.from("Correct horse battery staple 42", "utf8"));
      expect(await readFile(decrypted)).toEqual(payload);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a wrong password and never leaves a partial plaintext output", async () => {
    const directory = await mkdtemp(join(tmpdir(), "royalschool-crypto-test-"));
    try {
      const input = join(directory, "input.zip");
      const encrypted = join(directory, "backup.zip.enc");
      const decrypted = join(directory, "wrong-password.zip");
      await writeFile(input, Buffer.from("test payload"));
      await encryptBackupFile(input, encrypted, Buffer.from("correct password 123", "utf8"));
      await expect(decryptBackupFile(encrypted, decrypted, Buffer.from("wrong password 456", "utf8"))).rejects.toThrow();
      await expect(readFile(decrypted)).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects weak passphrases", async () => {
    const directory = await mkdtemp(join(tmpdir(), "royalschool-crypto-test-"));
    try {
      const input = join(directory, "input.zip");
      await writeFile(input, Buffer.from("test payload"));
      await expect(encryptBackupFile(input, join(directory, "weak.zip.enc"), Buffer.from("short", "utf8"))).rejects.toThrow("BACKUP_PASSPHRASE_INVALID");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
