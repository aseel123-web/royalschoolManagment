export type BackupColumn = {
  name: string;
  data_type: string;
  udt_name: string;
  nullable: boolean;
  generated: "NEVER" | "ALWAYS";
  identity_generation: "ALWAYS" | "BY DEFAULT" | null;
  sequence_backed: boolean;
};

export type BackupForeignKey = {
  name: string;
  columns: string[];
  referenced_schema: string;
  referenced_table: string;
  referenced_columns: string[];
  deferrable: boolean;
};

export type BackupTable = {
  name: string;
  file: string;
  rows: number;
  columns: BackupColumn[];
  primary_key: string[];
  foreign_keys: BackupForeignKey[];
};

const SENSITIVE_COLUMN_NAME = /(?:password|passwd|secret|token|credential|api[_-]?key|private[_-]?key|session)/i;

export function findSensitiveColumns(columns: Array<{ name: string }>): string[] {
  return columns.map(column => column.name).filter(name => SENSITIVE_COLUMN_NAME.test(name));
}

export function assertNoSensitiveColumns(tableName: string, columns: Array<{ name: string }>): void {
  if (findSensitiveColumns(columns).length) throw new Error(`SENSITIVE_PUBLIC_COLUMN:${tableName}`);
}

export function orderBackupTables(tables: BackupTable[]): string[] {
  const byName = new Map(tables.map(table => [table.name, table]));
  if (byName.size !== tables.length) throw new Error("DUPLICATE_BACKUP_TABLE");

  const dependencies = new Map<string, Set<string>>();
  for (const table of tables) {
    const required = new Set<string>();
    for (const foreignKey of table.foreign_keys) {
      if (foreignKey.referenced_schema !== "public" || foreignKey.deferrable) continue;
      if (byName.has(foreignKey.referenced_table)) required.add(foreignKey.referenced_table);
    }
    dependencies.set(table.name, required);
  }

  const ordered: string[] = [];
  const remaining = new Set(byName.keys());
  while (remaining.size) {
    const ready = [...remaining].filter(name => [...(dependencies.get(name) ?? [])].every(parent => !remaining.has(parent)));
    if (!ready.length) throw new Error("NON_DEFERRABLE_FOREIGN_KEY_CYCLE");
    ready.sort((a, b) => a.localeCompare(b));
    for (const name of ready) {
      ordered.push(name);
      remaining.delete(name);
    }
  }
  return ordered;
}

const BYTEA_MARKER = "__royal_school_backup_bytea_v1";

function normalizeValue(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return { [BYTEA_MARKER]: value.toString("base64") };
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, normalizeValue(child)]));
  }
  return value;
}

export function serializeBackupRow(row: Record<string, unknown>, columns: BackupColumn[]): Record<string, unknown> {
  const insertable = columns.filter(column => column.generated !== "ALWAYS");
  return Object.fromEntries(insertable.map(column => [column.name, normalizeValue(row[column.name] ?? null)]));
}

export function deserializeBackupValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deserializeBackupValue);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 1 && entries[0][0] === BYTEA_MARKER && typeof entries[0][1] === "string") {
      return Buffer.from(entries[0][1], "base64");
    }
    return Object.fromEntries(entries.map(([key, child]) => [key, deserializeBackupValue(child)]));
  }
  return value;
}

export function remapAuthReferences(
  table: BackupTable,
  row: Record<string, unknown>,
  userIdMap: Map<string, string>,
): Record<string, unknown> {
  const mapped = { ...row };
  for (const foreignKey of table.foreign_keys) {
    const isAuthReference = foreignKey.referenced_schema === "auth" && foreignKey.referenced_table === "users";
    const isProfileReference = foreignKey.referenced_schema === "public" && foreignKey.referenced_table === "profiles";
    if (!isAuthReference && !isProfileReference) continue;
    for (const column of foreignKey.columns) {
      const value = mapped[column];
      if (typeof value === "string" && userIdMap.has(value)) mapped[column] = userIdMap.get(value)!;
    }
  }
  return mapped;
}
