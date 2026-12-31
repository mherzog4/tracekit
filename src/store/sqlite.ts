export type SqlValue = string | number | bigint | null | Uint8Array;

export interface SqliteStatement {
  all(...params: SqlValue[]): Record<string, unknown>[];
  get(...params: SqlValue[]): Record<string, unknown> | undefined;
  run(...params: SqlValue[]): void;
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface OpenSqliteOptions {
  readonly?: boolean;
}

export function isBunRuntime(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
}

export async function openSqlite(path: string, options: OpenSqliteOptions = {}): Promise<SqliteDatabase> {
  if (isBunRuntime()) {
    const { Database } = await import("bun:sqlite");
    const db = new Database(path, {
      readonly: options.readonly ?? false,
      create: !(options.readonly ?? false),
      readwrite: !(options.readonly ?? false),
    });
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA foreign_keys = ON");
    return wrapBun(db);
  }

  suppressSqliteExperimentalWarning();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, {
    readOnly: options.readonly ?? false,
    timeout: 5000,
    enableForeignKeyConstraints: true,
  });
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  return wrapNode(db);
}

function suppressSqliteExperimentalWarning(): void {
  const flag = process as NodeJS.Process & { __tracekitSqliteWarning?: boolean };
  if (flag.__tracekitSqliteWarning) return;
  flag.__tracekitSqliteWarning = true;
  const original = process.emitWarning.bind(process);
  process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
    const message = typeof warning === "string" ? warning : warning.message;
    const type = typeof args[0] === "string" ? args[0] : (args[0] as { type?: string } | undefined)?.type;
    if ((type === "ExperimentalWarning" || warning instanceof Error) && /SQLite is an experimental/i.test(message)) {
      return;
    }
    return (original as (...inner: unknown[]) => void)(warning, ...args);
  }) as typeof process.emitWarning;
}

function wrapBun(db: {
  exec(sql: string): unknown;
  query(sql: string): {
    all(...params: SqlValue[]): unknown[];
    get(...params: SqlValue[]): unknown;
    run(...params: SqlValue[]): unknown;
  };
  close(): void;
}): SqliteDatabase {
  return {
    exec(sql) {
      db.exec(sql);
    },
    prepare(sql) {
      const stmt = db.query(sql);
      return {
        all(...params) {
          return stmt.all(...params) as Record<string, unknown>[];
        },
        get(...params) {
          const row = stmt.get(...params);
          return row == null ? undefined : (row as Record<string, unknown>);
        },
        run(...params) {
          stmt.run(...params);
        },
      };
    },
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback failures
        }
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}

function wrapNode(db: {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: SqlValue[]): unknown[];
    get(...params: SqlValue[]): unknown;
    run(...params: SqlValue[]): unknown;
  };
  close(): void;
}): SqliteDatabase {
  return {
    exec(sql) {
      db.exec(sql);
    },
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        all(...params) {
          return stmt.all(...params) as Record<string, unknown>[];
        },
        get(...params) {
          const row = stmt.get(...params);
          return row == null ? undefined : (row as Record<string, unknown>);
        },
        run(...params) {
          stmt.run(...params);
        },
      };
    },
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback failures
        }
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}
