import { DatabaseSync, backup as sqliteBackup, type SQLInputValue } from 'node:sqlite';

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqliteStatement {
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
  run: (...params: unknown[]) => SqliteRunResult;
}

export interface SqliteTransactionFn<F extends (...args: any[]) => any> {
  (...args: Parameters<F>): ReturnType<F>;
  immediate: (...args: Parameters<F>) => ReturnType<F>;
  deferred: (...args: Parameters<F>) => ReturnType<F>;
  exclusive: (...args: Parameters<F>) => ReturnType<F>;
}

function normalizeParams(params: unknown[]): SQLInputValue[] {
  const flat =
    params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
  return flat.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return v as SQLInputValue;
  });
}

function toPlainObject(row: unknown): unknown {
  if (row && typeof row === 'object' && !Buffer.isBuffer(row) && !(row instanceof Uint8Array)) {
    return Object.assign({}, row);
  }
  return row;
}

/**
 * Lightweight synchronous SQLite wrapper backed by Node.js 22's built-in `node:sqlite`.
 * Requires zero native C++ compilation (`node-gyp`, Python, or Visual Studio Build Tools)
 * so portable Windows installations work out of the box without Administrator access.
 */
export class SqliteDatabase {
  private readonly inner: DatabaseSync;
  private isOpen = true;
  private txDepth = 0;

  constructor(filename: string, options?: { readonly?: boolean }) {
    this.inner = new DatabaseSync(filename, {
      readOnly: Boolean(options?.readonly),
    });
  }

  public get open(): boolean {
    return this.isOpen;
  }

  public exec(sql: string): this {
    this.inner.exec(sql);
    return this;
  }

  public pragma(pragmaSql: string): unknown {
    return this.inner.prepare(`PRAGMA ${pragmaSql}`).all().map(toPlainObject);
  }

  public prepare(sql: string): SqliteStatement {
    const stmt = this.inner.prepare(sql);
    return {
      get: (...params: unknown[]) => {
        const row = stmt.get(...normalizeParams(params));
        return row === undefined ? undefined : toPlainObject(row);
      },
      all: (...params: unknown[]) => {
        return stmt.all(...normalizeParams(params)).map(toPlainObject);
      },
      run: (...params: unknown[]) => {
        const res = stmt.run(...normalizeParams(params));
        return {
          changes: Number(res.changes),
          lastInsertRowid: Number(res.lastInsertRowid),
        };
      },
    };
  }

  public transaction<F extends (...args: any[]) => any>(fn: F): SqliteTransactionFn<F> {
    const runWithMode = (mode: '' | 'IMMEDIATE' | 'DEFERRED' | 'EXCLUSIVE', args: Parameters<F>): ReturnType<F> => {
      const depth = this.txDepth;
      const savepoint = `hpk_sp_${depth}`;
      if (depth === 0) {
        this.inner.exec(mode ? `BEGIN ${mode}` : 'BEGIN');
      } else {
        this.inner.exec(`SAVEPOINT ${savepoint}`);
      }
      this.txDepth += 1;
      try {
        const result = fn(...args);
        this.txDepth -= 1;
        if (depth === 0) {
          this.inner.exec('COMMIT');
        } else {
          this.inner.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
        return result;
      } catch (err) {
        this.txDepth -= 1;
        try {
          if (depth === 0) {
            this.inner.exec('ROLLBACK');
          } else {
            this.inner.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            this.inner.exec(`RELEASE SAVEPOINT ${savepoint}`);
          }
        } catch {
          // ignore rollback error if connection already rolled back
        }
        throw err;
      }
    };

    const wrapper = ((...args: Parameters<F>) => runWithMode('', args)) as SqliteTransactionFn<F>;
    wrapper.immediate = (...args: Parameters<F>) => runWithMode('IMMEDIATE', args);
    wrapper.deferred = (...args: Parameters<F>) => runWithMode('DEFERRED', args);
    wrapper.exclusive = (...args: Parameters<F>) => runWithMode('EXCLUSIVE', args);
    return wrapper;
  }

  public async backup(destinationFile: string): Promise<void> {
    await sqliteBackup(this.inner, destinationFile);
  }

  public close(): void {
    if (this.isOpen) {
      this.inner.close();
      this.isOpen = false;
    }
  }
}

export default SqliteDatabase;
