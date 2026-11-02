import { describe, expect, it } from "vitest";
import {
  assertNoSensitiveColumns,
  deserializeBackupValue,
  orderBackupTables,
  remapAuthReferences,
  serializeBackupRow,
  type BackupTable,
} from "./backupFormat";

const base = (name: string): BackupTable => ({
  name,
  file: `database/public/${name}.ndjson`,
  rows: 0,
  columns: [
    { name: "id", data_type: "uuid", udt_name: "uuid", nullable: false, generated: "NEVER", identity_generation: null, sequence_backed: false },
    { name: "payload", data_type: "jsonb", udt_name: "jsonb", nullable: true, generated: "NEVER", identity_generation: null, sequence_backed: false },
  ],
  primary_key: ["id"],
  foreign_keys: [],
});

describe("backup data format safety", () => {
  it("rejects a public table with a credential-like column rather than exporting it", () => {
    expect(() => assertNoSensitiveColumns("app_settings", [{ name: "school_name" }, { name: "api_secret" }]))
      .toThrow("SENSITIVE_PUBLIC_COLUMN:app_settings");
  });

  it("orders public parents before children while allowing external auth dependencies", () => {
    const parent = base("students");
    const child = base("payments");
    child.foreign_keys.push({
      name: "payments_student_id_fkey",
      columns: ["student_id"],
      referenced_schema: "public",
      referenced_table: "students",
      referenced_columns: ["id"],
      deferrable: false,
    });
    const profiles = base("profiles");
    profiles.foreign_keys.push({
      name: "profiles_id_fkey",
      columns: ["id"],
      referenced_schema: "auth",
      referenced_table: "users",
      referenced_columns: ["id"],
      deferrable: false,
    });
    const order = orderBackupTables([child, profiles, parent]);
    expect(order.indexOf("students")).toBeLessThan(order.indexOf("payments"));
    expect(order).toContain("profiles");
  });

  it("rejects cycles that cannot be deferred and allows deferrable constraints", () => {
    const a = base("a");
    const b = base("b");
    a.foreign_keys.push({ name: "a_b", columns: ["b_id"], referenced_schema: "public", referenced_table: "b", referenced_columns: ["id"], deferrable: false });
    b.foreign_keys.push({ name: "b_a", columns: ["a_id"], referenced_schema: "public", referenced_table: "a", referenced_columns: ["id"], deferrable: false });
    expect(() => orderBackupTables([a, b])).toThrow("NON_DEFERRABLE_FOREIGN_KEY_CYCLE");
    a.foreign_keys[0].deferrable = true;
    b.foreign_keys[0].deferrable = true;
    expect(orderBackupTables([a, b])).toHaveLength(2);
  });

  it("omits generated columns and safely round-trips bytea values", () => {
    const columns = [...base("items").columns, {
      name: "calculated", data_type: "integer", udt_name: "int4", nullable: true, generated: "ALWAYS" as const, identity_generation: null, sequence_backed: false,
    }];
    const row = serializeBackupRow({ id: "1", payload: { doc: true }, calculated: 5, bytes: Buffer.from("school") }, columns);
    expect(row).not.toHaveProperty("calculated");
    const bytea = serializeBackupRow({ id: "1", payload: { bytes: Buffer.from("school") } }, [columns[0], columns[1]]);
    const decoded = deserializeBackupValue(bytea.payload) as { bytes: Buffer };
    expect(decoded.bytes.toString("utf8")).toBe("school");
  });

  it("remaps references to recreated auth users in every declared FK column", () => {
    const profiles = base("profiles");
    profiles.foreign_keys.push({ name: "profiles_id_auth_fk", columns: ["id"], referenced_schema: "auth", referenced_table: "users", referenced_columns: ["id"], deferrable: false });
    const mapped = remapAuthReferences(profiles, { id: "old-user-id", name: "المدير" }, new Map([["old-user-id", "new-user-id"]]));
    expect(mapped.id).toBe("new-user-id");
  });
});
