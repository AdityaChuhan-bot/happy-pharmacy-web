import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { ServerConfig } from '../config';
import { resolveSafePath } from '../config';
import type { KhataDatabase } from '../db';
import type { SyncEventBus } from '../events';
import type { LedgerService } from './ledgerService';
import { decryptBackupBuffer, encryptBackupBuffer } from '../../src/shared/cryptoBackup';
import type { BackupRecord } from '../../src/shared/types';

export class BackupService {
  private autoTimer: NodeJS.Timeout | null = null;
  private lastAutoDate: string | null = null;

  constructor(
    private readonly db: KhataDatabase,
    private readonly config: ServerConfig,
    private readonly ledger: LedgerService,
    private readonly events: SyncEventBus,
  ) {}

  public startDailyAutoBackupScheduler(): void {
    if (!this.config.autoBackupPassphrase || this.config.autoBackupPassphrase.length < 6) {
      return;
    }
    this.autoTimer = setInterval(() => {
      const now = new Date();
      const today = now.toISOString().slice(0, 10);
      if (now.getHours() >= this.config.autoBackupHour && this.lastAutoDate !== today) {
        this.lastAutoDate = today;
        this.createEncryptedBackup(this.config.autoBackupPassphrase, 'AUTO').catch((err) => {
          console.error('[BackupService] Scheduled auto-backup failed:', err);
        });
      }
    }, 15 * 60 * 1000);
    if (typeof this.autoTimer.unref === 'function') {
      this.autoTimer.unref();
    }
  }

  public stopScheduler(): void {
    if (this.autoTimer) {
      clearInterval(this.autoTimer);
      this.autoTimer = null;
    }
  }

  public listBackups(): BackupRecord[] {
    return this.db.raw
      .prepare('SELECT * FROM backup_history ORDER BY created_at DESC')
      .all() as BackupRecord[];
  }

  public getBackupFilePath(backupId: string): { record: BackupRecord; filePath: string } {
    const record = this.db.raw.prepare('SELECT * FROM backup_history WHERE id = ?').get(backupId) as
      | BackupRecord
      | undefined;
    if (!record) {
      throw Object.assign(new Error('Backup record not found.'), { status: 404, code: 'BACKUP_NOT_FOUND' });
    }
    const filePath = resolveSafePath(this.config.backupsDir, record.filename);
    if (!fs.existsSync(filePath)) {
      throw Object.assign(new Error('Backup file is missing from local storage.'), {
        status: 404,
        code: 'BACKUP_FILE_MISSING',
      });
    }
    return { record, filePath };
  }

  /**
   * Uses SQLite Online Backup API (safe during active WAL writes), verifies integrity + balances,
   * then encrypts with AES-256-GCM into .hpkbak.
   */
  public async createEncryptedBackup(
    passphrase: string,
    triggerType: BackupRecord['trigger_type'] = 'MANUAL',
  ): Promise<BackupRecord> {
    if (!passphrase || passphrase.length < 6) {
      throw Object.assign(new Error('Backup passphrase must be at least 6 characters.'), {
        status: 400,
        code: 'INVALID_PASSPHRASE',
      });
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tempSqlitePath = path.join(this.config.tmpDir, `snap-${stamp}-${crypto.randomBytes(4).toString('hex')}.sqlite`);
    const filename = `happy-pharmacy-${triggerType.toLowerCase()}-${stamp}.hpkbak`;
    const finalPath = resolveSafePath(this.config.backupsDir, filename);

    try {
      await this.db.raw.backup(tempSqlitePath);

      // Verify integrity and financial balances on the snapshot before encrypting
      const snapConn = new Database(tempSqlitePath, { readonly: true });
      let integrityOk = false;
      try {
        const check = this.ledger.verifyLedgerBalances(snapConn);
        integrityOk = check.sqlite_ok && check.balances_ok;
        if (!integrityOk) {
          throw Object.assign(new Error('Backup snapshot failed integrity or balance reconciliation check.'), {
            status: 500,
            code: 'INTEGRITY_CHECK_FAILED',
            details: check,
          });
        }
      } finally {
        snapConn.close();
      }

      const plaintext = fs.readFileSync(tempSqlitePath);
      const { envelope, plaintextSha256 } = encryptBackupBuffer(plaintext, passphrase);
      fs.writeFileSync(finalPath, envelope, { mode: 0o600 });

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      this.db.raw
        .prepare(
          `INSERT INTO backup_history (id, filename, size_bytes, sha256, encrypted, trigger_type, integrity_ok, verified_at, created_at)
           VALUES (?, ?, ?, ?, 1, ?, 1, ?, ?)`,
        )
        .run(id, filename, envelope.length, plaintextSha256, triggerType, now, now);

      this.pruneOldAutoBackups();

      return this.db.raw.prepare('SELECT * FROM backup_history WHERE id = ?').get(id) as BackupRecord;
    } finally {
      if (fs.existsSync(tempSqlitePath)) {
        fs.rmSync(tempSqlitePath, { force: true });
      }
    }
  }

  /**
   * Non-destructive restore test: decrypts backup into temp path, runs PRAGMA integrity_check & balance sum check,
   * and returns exact counts & balances without disturbing the live database.
   */
  public verifyBackupBuffer(
    envelope: Buffer,
    passphrase: string,
    backupIdToMark?: string,
  ): {
    integrity_ok: boolean;
    balances_ok: boolean;
    sha256: string;
    accounts_count: number;
    invoices_count: number;
    ledger_entries_count: number;
    total_receivable_paise: number;
    total_payable_paise: number;
  } {
    const { plaintext, plaintextSha256 } = decryptBackupBuffer(envelope, passphrase);
    const tempPath = path.join(this.config.tmpDir, `verify-${crypto.randomBytes(6).toString('hex')}.sqlite`);

    try {
      fs.writeFileSync(tempPath, plaintext, { mode: 0o600 });
      const testConn = new Database(tempPath, { readonly: true });
      try {
        const check = this.ledger.verifyLedgerBalances(testConn);
        const accountsCount = (testConn.prepare('SELECT COUNT(*) AS c FROM accounts').get() as { c: number }).c;
        const invoicesCount = (testConn.prepare('SELECT COUNT(*) AS c FROM invoices').get() as { c: number }).c;
        const ledgerCount = (testConn.prepare('SELECT COUNT(*) AS c FROM ledger_entries').get() as { c: number }).c;
        const totals = testConn
          .prepare(
            `SELECT
              COALESCE(SUM(CASE WHEN account_type = 'CUSTOMER' AND current_balance_paise > 0 THEN current_balance_paise ELSE 0 END), 0) AS rec,
              COALESCE(SUM(CASE WHEN account_type = 'SUPPLIER' AND current_balance_paise > 0 THEN current_balance_paise ELSE 0 END), 0) AS pay
             FROM accounts`,
          )
          .get() as { rec: number; pay: number };

        if (backupIdToMark && check.sqlite_ok && check.balances_ok) {
          this.db.raw
            .prepare('UPDATE backup_history SET integrity_ok = 1, verified_at = ? WHERE id = ?')
            .run(new Date().toISOString(), backupIdToMark);
        }

        return {
          integrity_ok: check.sqlite_ok,
          balances_ok: check.balances_ok,
          sha256: plaintextSha256,
          accounts_count: accountsCount,
          invoices_count: invoicesCount,
          ledger_entries_count: ledgerCount,
          total_receivable_paise: totals.rec,
          total_payable_paise: totals.pay,
        };
      } finally {
        testConn.close();
      }
    } finally {
      if (fs.existsSync(tempPath)) {
        fs.rmSync(tempPath, { force: true });
      }
    }
  }

  /**
   * Full atomic restore: verifies backup first, takes an automatic pre-restore safety snapshot,
   * swaps the SQLite file cleanly, reopens WAL connection, and broadcasts sync:reset.
   */
  public async restoreFromBuffer(envelope: Buffer, passphrase: string): Promise<{
    restored: boolean;
    safety_backup_filename: string;
    verification: ReturnType<BackupService['verifyBackupBuffer']>;
  }> {
    const verification = this.verifyBackupBuffer(envelope, passphrase);
    if (!verification.integrity_ok || !verification.balances_ok) {
      throw Object.assign(new Error('Refusing restore: backup failed integrity verification.'), {
        status: 400,
        code: 'BACKUP_CORRUPT',
      });
    }

    // Take an automatic pre-restore safety backup using the same passphrase
    const safetyBackup = await this.createEncryptedBackup(passphrase, 'PRE_RESTORE');
    const { plaintext } = decryptBackupBuffer(envelope, passphrase);

    const stagedPath = `${this.db.dbPath}.restore-staging`;
    fs.writeFileSync(stagedPath, plaintext, { mode: 0o600 });

    this.db.close();
    try {
      // Remove stale WAL/SHM sidecar files before swapping
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${this.db.dbPath}${suffix}`;
        if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
      }
      fs.renameSync(stagedPath, this.db.dbPath);
    } finally {
      if (fs.existsSync(stagedPath)) fs.rmSync(stagedPath, { force: true });
      this.db.reopen();
    }

    this.events.broadcast('sync:reset', {
      reason: 'DATABASE_RESTORED',
      latest_cursor: this.db.getLatestCursor(),
      ts: new Date().toISOString(),
    });

    return {
      restored: true,
      safety_backup_filename: safetyBackup.filename,
      verification,
    };
  }

  private pruneOldAutoBackups(): void {
    const autos = this.db.raw
      .prepare("SELECT id, filename FROM backup_history WHERE trigger_type = 'AUTO' ORDER BY created_at DESC")
      .all() as Array<{ id: string; filename: string }>;

    if (autos.length <= 20) return;
    const toDelete = autos.slice(20);
    for (const item of toDelete) {
      try {
        const p = resolveSafePath(this.config.backupsDir, item.filename);
        if (fs.existsSync(p)) fs.rmSync(p, { force: true });
        this.db.raw.prepare('DELETE FROM backup_history WHERE id = ?').run(item.id);
      } catch {
        // ignore prune error
      }
    }
  }
}
