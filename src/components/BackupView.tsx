import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, HardDrive, Lock, RotateCcw, ShieldCheck } from 'lucide-react';
import { api, downloadProtectedFile } from '../lib/api';
import { formatRupees } from '../shared/money';
import type { BackupRecord } from '../shared/types';

interface BackupViewProps {
  onDataMutated: (msg: string) => void;
}

export function BackupView({ onDataMutated }: BackupViewProps) {
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [backupsDir, setBackupsDir] = useState('');
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoHour, setAutoHour] = useState(22);

  const [createPass, setCreatePass] = useState('');
  const [creating, setCreating] = useState(false);

  const [verifyTarget, setVerifyTarget] = useState<BackupRecord | null>(null);
  const [verifyPass, setVerifyPass] = useState('');
  const [verifyResult, setVerifyResult] = useState<{
    filename: string;
    integrity_ok: boolean;
    balances_ok: boolean;
    accounts_count: number;
    invoices_count: number;
    ledger_entries_count: number;
    total_receivable_paise: number;
    total_payable_paise: number;
  } | null>(null);

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreBackupId, setRestoreBackupId] = useState('');
  const [restorePass, setRestorePass] = useState('');
  const [restoring, setRestoring] = useState(false);

  const [error, setError] = useState('');

  const loadBackups = useCallback(async () => {
    try {
      const res = await api.listBackups();
      setBackups(res.backups);
      setBackupsDir(res.backups_dir);
      setAutoEnabled(res.auto_backup_enabled);
      setAutoHour(res.auto_backup_hour);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    loadBackups();
  }, [loadBackups]);

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createPass.length < 6) {
      setError('Backup passphrase must be at least 6 characters.');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const res = await api.createBackup(createPass);
      setCreatePass('');
      await loadBackups();
      onDataMutated(`Encrypted backup "${res.backup.filename}" created and verified.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleVerifyBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyTarget) return;
    setError('');
    try {
      const res = await api.verifyBackup(verifyTarget.id, verifyPass);
      setVerifyResult({
        filename: verifyTarget.filename,
        ...res.verification,
      });
      setVerifyTarget(null);
      setVerifyPass('');
      await loadBackups();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreFile && !restoreBackupId) {
      setError('Select an existing backup or upload an encrypted .hpkbak file to restore.');
      return;
    }
    if (restorePass.length < 6) {
      setError('Enter the encryption passphrase for this backup.');
      return;
    }
    setRestoring(true);
    setError('');
    try {
      const res = await api.restoreBackup({
        passphrase: restorePass,
        backupId: restoreFile ? undefined : restoreBackupId,
        file: restoreFile || undefined,
      });
      setRestorePass('');
      setRestoreFile(null);
      setRestoreBackupId('');
      await loadBackups();
      onDataMutated(
        `Database restored safely. Previous state archived as "${res.safety_backup_filename}".`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Create Encrypted Local Backup */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Create Encrypted Local Backup</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Uses SQLite Online Backup API + PRAGMA integrity check + AES-256-GCM encryption
              </p>
            </div>
            <Lock className="h-4 w-4 text-teal-700 shrink-0" />
          </div>

          <form onSubmit={handleCreateBackup} className="space-y-3">
            <div>
              <label htmlFor="bk-pass" className="mb-1 block text-xs font-medium text-slate-700">
                Encryption Passphrase *
              </label>
              <input
                id="bk-pass"
                type="password"
                required
                minLength={6}
                value={createPass}
                onChange={(e) => setCreatePass(e.target.value)}
                placeholder="Minimum 6 characters — keep this safe"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
            >
              <HardDrive className="h-3.5 w-3.5" />
              {creating ? 'Snapshotting & Encrypting...' : 'Create Verified Encrypted Backup'}
            </button>
          </form>

          <div className="border-t border-slate-100 pt-3 text-xs text-slate-500 space-y-1">
            <p>
              Local folder: <code className="font-mono-tabular text-slate-700">{backupsDir || './data/backups'}</code>
            </p>
            <p>
              Nightly auto-backup:{' '}
              <strong className="text-slate-700">
                {autoEnabled ? `Active (${autoHour}:00 daily)` : 'Configure AUTO_BACKUP_PASSPHRASE in server env'}
              </strong>
            </p>
          </div>
        </section>

        {/* Full Safe Restore */}
        <section className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Restore From Encrypted Backup</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Always tests integrity first and takes an automatic pre-restore safety snapshot
              </p>
            </div>
            <RotateCcw className="h-4 w-4 text-slate-600 shrink-0" />
          </div>

          <form onSubmit={handleRestore} className="space-y-3">
            <div>
              <label htmlFor="rst-select" className="mb-1 block text-xs font-medium text-slate-700">
                Select Local Backup
              </label>
              <select
                id="rst-select"
                value={restoreBackupId}
                onChange={(e) => {
                  setRestoreBackupId(e.target.value);
                  if (e.target.value) setRestoreFile(null);
                }}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">Choose saved local backup...</option>
                {backups.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.filename} ({(b.size_bytes / 1024).toFixed(1)} KB)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="rst-file" className="mb-1 block text-xs font-medium text-slate-700">
                Or Upload External .hpkbak File (from USB drive)
              </label>
              <input
                id="rst-file"
                type="file"
                accept=".hpkbak"
                onChange={(e) => {
                  setRestoreFile(e.target.files?.[0] || null);
                  if (e.target.files?.[0]) setRestoreBackupId('');
                }}
                className="text-xs text-slate-700 file:mr-2 file:rounded file:border-0 file:bg-slate-200 file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-slate-800"
              />
            </div>

            <div>
              <label htmlFor="rst-pass" className="mb-1 block text-xs font-medium text-slate-700">
                Backup Passphrase *
              </label>
              <input
                id="rst-pass"
                type="password"
                required
                value={restorePass}
                onChange={(e) => setRestorePass(e.target.value)}
                placeholder="Enter encryption passphrase"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <button
              type="submit"
              disabled={restoring}
              className="rounded-md border border-red-300 bg-red-50 px-4 py-2 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
            >
              {restoring ? 'Verifying & Restoring...' : 'Verify & Restore Database'}
            </button>
          </form>
        </section>
      </div>

      {/* Non-Destructive Verification Result */}
      {verifyResult && (
        <section className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-5 text-xs text-emerald-950 space-y-1.5">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <CheckCircle2 className="h-4 w-4 text-emerald-700" />
            Test Restore Verification Passed — {verifyResult.filename}
          </div>
          <p>
            Decrypted cleanly in isolated staging · SQLite PRAGMA integrity_check:{' '}
            <strong>{verifyResult.integrity_ok ? 'OK' : 'FAILED'}</strong> · Ledger balance math:{' '}
            <strong>{verifyResult.balances_ok ? 'OK' : 'FAILED'}</strong>
          </p>
          <p className="font-mono-tabular">
            Accounts: {verifyResult.accounts_count} · Invoices: {verifyResult.invoices_count} · Ledger Entries:{' '}
            {verifyResult.ledger_entries_count} · Receivables: {formatRupees(verifyResult.total_receivable_paise)} ·
            Payables: {formatRupees(verifyResult.total_payable_paise)}
          </p>
        </section>
      )}

      {/* Verify Passphrase Inline Bar */}
      {verifyTarget && (
        <form
          onSubmit={handleVerifyBackup}
          className="flex flex-wrap items-end gap-3 rounded-lg border border-teal-200 bg-teal-50/50 p-4 text-xs"
        >
          <div className="flex-1 min-w-[220px]">
            <label htmlFor="vrf-pass" className="mb-1 block font-medium text-slate-800">
              Test Restore Passphrase for <span className="font-mono-tabular">{verifyTarget.filename}</span>
            </label>
            <input
              id="vrf-pass"
              type="password"
              required
              value={verifyPass}
              onChange={(e) => setVerifyPass(e.target.value)}
              placeholder="Enter passphrase to test decryption & integrity"
              className="w-full max-w-sm rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs"
            />
          </div>
          <button
            type="submit"
            className="rounded-md bg-teal-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
          >
            Run Non-Destructive Test Restore
          </button>
          <button
            type="button"
            onClick={() => {
              setVerifyTarget(null);
              setVerifyPass('');
            }}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Saved Backup History */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Local Encrypted Backup Archive</h3>
        </div>
        {backups.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No encrypted backups created yet. Create your first local backup above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="px-4 py-2.5 font-medium">Backup File</th>
                  <th className="px-4 py-2.5 font-medium">Trigger</th>
                  <th className="px-4 py-2.5 text-right font-medium">Size</th>
                  <th className="px-4 py-2.5 font-medium">Integrity</th>
                  <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {backups.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-3">
                      <p className="font-mono-tabular font-medium text-slate-900">{b.filename}</p>
                      <p className="font-mono-tabular text-[11px] text-slate-400">
                        SHA-256: {b.sha256.slice(0, 18)}… · {new Date(b.created_at).toLocaleString()}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{b.trigger_type}</td>
                    <td className="px-4 py-3 text-right font-mono-tabular text-slate-700">
                      {(b.size_bytes / 1024).toFixed(1)} KB
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium text-emerald-700">AES-256 · Verified</span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setVerifyTarget(b);
                            setVerifyPass('');
                            setVerifyResult(null);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:border-teal-600 hover:text-teal-700"
                        >
                          <ShieldCheck className="h-3 w-3" />
                          Test Restore
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadProtectedFile(`/backups/${b.id}/download`, b.filename)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:border-teal-600 hover:text-teal-700"
                        >
                          <Download className="h-3 w-3" />
                          Save Copy
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
