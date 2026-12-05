import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type { ServerConfig } from './config';
import { detectLanInterfaces, isLoopbackIp } from './config';
import type { KhataDatabase } from './db';
import type { SyncEventBus } from './events';
import {
  type AuthenticatedRequest,
  executeWithIdempotency,
  type SecurityManager,
} from './security';
import type { BackupService } from './services/backupService';
import type { HttpError, LedgerService } from './services/ledgerService';
import type { MigrationService } from './services/migrationService';
import { generateAccountStatementPdfBuffer, generateGstInvoicePdfBuffer } from './services/pdfService';
import { buildKhataMessage, type MessageTemplateType } from '../src/shared/messaging';
import type { AccountType, NetworkInfo, PairedDevice } from '../src/shared/types';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

export function createApiRouter(deps: {
  config: ServerConfig;
  db: KhataDatabase;
  events: SyncEventBus;
  security: SecurityManager;
  ledger: LedgerService;
  backups: BackupService;
  migration: MigrationService;
}) {
  const router = express.Router();
  const { config, db, events, security, ledger, backups, migration } = deps;

  router.use(security.lanGuardMiddleware);

  // 1. Unauthenticated liveness & pairing claim + desktop loopback session bootstrap
  router.get('/health', (_req, res) => {
    const nowMs = Date.now();
    res.json({
      status: 'ok',
      app: 'Happy Pharmacy Khata',
      server_time: new Date(nowMs).toISOString(),
      https_enabled: config.enableLocalHttps,
      latest_cursor: db.getLatestCursor(),
      // Android HealthResponseDto contract
      service: 'HappyPharmacyDesktop',
      apiVersion: 1,
      desktopId: security.desktopId,
      desktopName: security.getDesktopDisplayName(),
      certPinSha256: security.tlsMaterial.spkiSha256Pin,
      nextCertPinSha256: null,
      serverTimeMs: nowMs,
    });
  });

  router.post('/session/desktop', (req, res) => {
    if (config.enforceLanOnly && !isLoopbackIp(req.socket.remoteAddress || req.ip)) {
      res.status(403).json({
        error: {
          code: 'LOOPBACK_ONLY',
          message: 'Desktop session bootstrap is only available from the host computer. Pair Android using the QR code.',
        },
      });
      return;
    }
    res.json({
      token: security.getDesktopBootstrapToken(),
      device_id: 'desktop-web',
      latest_cursor: db.getLatestCursor(),
    });
  });

  const handlePairingClaim = (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body || {};
      const code = body.pairingCode ?? body.code;
      const deviceName = body.deviceName ?? body.device_name;
      const androidDeviceId = body.androidDeviceId ?? body.android_device_id;
      const appVersion = body.appVersion ?? body.app_version;
      const platform = body.platform ?? 'android';
      const idempotencyKey = req.header('Idempotency-Key');

      const result = executeWithIdempotency(
        db,
        {
          idempotencyKey,
          method: 'POST',
          path: '/api/v1/pair/claim',
          requestBody: { code, deviceName, androidDeviceId, appVersion },
        },
        () => {
          const claimed = security.claimPairingCode({
            code,
            deviceName,
            androidDeviceId,
            appVersion,
            platform,
          });
          return { status: 201, body: claimed };
        },
      );

      if (!result.replayed) {
        events.broadcast('device:status', {
          connected_clients: events.getConnectedCount(),
          active_device_ids: events.getActiveDeviceIds(),
          newly_paired: result.body.device_name,
        });
      }
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  };

  // Canonical Android endpoint + legacy alias
  router.post('/pair/claim', handlePairingClaim);
  router.post('/pairing/claim', handlePairingClaim);

  // Everything below requires valid Bearer auth (desktop operator token or paired Android device token)
  router.use(security.authenticateMiddleware);

  // Android token rotation & self-unpair / desktop revoke endpoints
  router.post('/pair/rotate-token', (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.authIsDesktop || !req.authDeviceId) {
        res.status(400).json({
          error: {
            code: 'ANDROID_DEVICE_REQUIRED',
            message: 'Token rotation applies only to paired Android devices.',
          },
        });
        return;
      }
      const rotated = security.rotateDeviceToken(req.authDeviceId);
      res.json(rotated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/pair/revoke', (req: AuthenticatedRequest, res) => {
    const targetId = String(req.body?.androidDeviceId || req.body?.id || '').trim();
    if (!targetId) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'androidDeviceId is required.' },
      });
      return;
    }
    if (!req.authIsDesktop && req.authDeviceId !== targetId) {
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Devices can only revoke their own pairing session.' },
      });
      return;
    }
    const now = new Date().toISOString();
    const info = db.raw
      .prepare('UPDATE paired_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(now, targetId);
    if (info.changes > 0) {
      events.broadcast('device:status', {
        revoked_device_id: targetId,
        connected_clients: events.getConnectedCount(),
      });
    }
    res.json({ revoked: info.changes > 0, id: targetId, revoked_at: now });
  });

  // 2. Real-time Server-Sent Events stream
  router.get('/events', (req: AuthenticatedRequest, res) => {
    const clientId = crypto.randomUUID();
    const deviceId = req.authDeviceId || 'desktop-web';
    events.addClient(clientId, deviceId, res, db.getLatestCursor());

    req.on('close', () => {
      events.removeClient(clientId);
    });
  });

  // 3. System network & pairing administration
  router.get('/system/network', (_req, res) => {
    const lanInterfaces = detectLanInterfaces();
    const lanIps = lanInterfaces.map((i) => i.address);
    const activeTls = lanIps.length > 0 ? security.refreshTlsMaterialForLanIps(lanIps) : security.tlsMaterial;
    const primaryLanIp = lanIps[0] ?? null;
    const sanSet = new Set(activeTls.sanIps);
    const certCoversLanIp = lanIps.length > 0 && lanIps.every((ip) => sanSet.has(ip));

    const info: NetworkInfo = {
      desktop_id: security.desktopId,
      desktop_name: security.getDesktopDisplayName(),
      hostname: os.hostname(),
      lan_ips: lanIps,
      lan_interfaces: lanInterfaces.map((i) => ({
        name: i.name,
        address: i.address,
        is_override: i.isOverride,
      })),
      primary_lan_ip: primaryLanIp,
      pairing_url: primaryLanIp && config.enableLocalHttps ? `https://${primaryLanIp}:${config.httpsPort}` : null,
      has_usable_lan_ip: lanIps.length > 0,
      http_port: config.port,
      https_port: config.httpsPort,
      https_enabled: config.enableLocalHttps,
      spki_sha256_pin: activeTls.spkiSha256Pin,
      visual_fingerprint: activeTls.visualFingerprintHex,
      cert_fingerprint_sha256: activeTls.certFingerprintSha256,
      cert_status: activeTls.regenerated ? 'REGENERATED' : 'VALID',
      cert_san_ips: activeTls.sanIps,
      cert_covers_lan_ip: certCoversLanIp,
      cert_valid_until: activeTls.validToIso,
      data_dir: config.dataDir,
      enforce_lan_only: config.enforceLanOnly,
      latest_cursor: db.getLatestCursor(),
      connected_sse_clients: events.getConnectedCount(),
    };
    res.json(info);
  });

  router.get('/system/ca-cert', (_req, res) => {
    res.setHeader('Content-Type', 'application/x-x509-ca-cert');
    res.setHeader('Content-Disposition', 'attachment; filename="happy-pharmacy-root-ca.crt"');
    res.send(security.tlsMaterial.caCertPem);
  });

  router.post('/pairing/session', async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!req.authIsDesktop) {
        res.status(403).json({
          error: { code: 'DESKTOP_ONLY', message: 'Pairing QR sessions can only be created from the desktop host.' },
        });
        return;
      }
      const session = await security.createPairingSession();
      res.status(201).json(session);
    } catch (err) {
      next(err);
    }
  });

  router.get('/devices', (_req, res) => {
    const rows = db.raw
      .prepare(
        `SELECT id, device_name, platform, token_prefix, paired_at, last_seen_at, last_cursor, revoked_at
         FROM paired_devices
         ORDER BY paired_at DESC`,
      )
      .all() as PairedDevice[];

    const activeAndroidItems = rows
      .filter((d) => !d.revoked_at)
      .map((d) => ({
        androidDeviceId: d.id,
        deviceName: d.device_name,
        appVersion: d.platform,
        pairedAtMs: Date.parse(d.paired_at) || 0,
        lastSeenAtMs: d.last_seen_at ? Date.parse(d.last_seen_at) || 0 : Date.parse(d.paired_at) || 0,
      }));

    res.json({
      devices: rows.map((d) => ({
        ...d,
        is_online: !d.revoked_at && events.isDeviceOnline(d.id),
      })),
      // Android PairedDevicesResponseDto contract
      items: activeAndroidItems,
    });
  });

  router.post('/devices/:id/revoke', (req: AuthenticatedRequest, res) => {
    if (!req.authIsDesktop) {
      res.status(403).json({
        error: { code: 'DESKTOP_ONLY', message: 'Only the desktop host can revoke paired devices.' },
      });
      return;
    }
    const now = new Date().toISOString();
    const info = db.raw
      .prepare('UPDATE paired_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(now, req.params.id);
    if (info.changes === 0) {
      res.status(404).json({ error: { code: 'DEVICE_NOT_FOUND', message: 'Active paired device not found.' } });
      return;
    }
    events.broadcast('device:status', {
      revoked_device_id: req.params.id,
      connected_clients: events.getConnectedCount(),
    });
    res.json({ revoked: true, id: req.params.id, revoked_at: now });
  });

  // 4. Business Settings
  router.get('/settings', (_req, res) => {
    res.json({ settings: ledger.getSettings() });
  });

  router.put('/settings', (req: AuthenticatedRequest, res, next) => {
    try {
      const expectedVersion =
        req.headers['x-expected-version'] !== undefined
          ? Number(req.headers['x-expected-version'])
          : req.body?.expected_version !== undefined
            ? Number(req.body.expected_version)
            : undefined;
      const result = ledger.updateSettings(req.body || {}, expectedVersion, req.authDeviceId || 'desktop-web');
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // 5. Accounts (Customers & Suppliers)
  router.get('/accounts', (req, res) => {
    const rawType = typeof req.query.type === 'string' ? req.query.type.toUpperCase() : undefined;
    const type: AccountType | undefined =
      rawType === 'CUSTOMER' || rawType === 'SUPPLIER' ? rawType : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const dueOnly = req.query.dueOnly === 'true' || req.query.dueOnly === '1';
    const includeArchived = req.query.includeArchived === 'true';

    res.json({
      accounts: ledger.listAccounts({ type, q, dueOnly, includeArchived }),
      latest_cursor: db.getLatestCursor(),
    });
  });

  router.post('/accounts', (req: AuthenticatedRequest, res, next) => {
    try {
      const idempotencyKey = req.header('Idempotency-Key');
      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: '/api/v1/accounts', requestBody: req.body },
        () => ({
          status: 201,
          body: ledger.createAccount(req.body || {}, req.authDeviceId || 'desktop-web'),
        }),
      );
      if (result.replayed) res.setHeader('X-Idempotent-Replay', 'true');
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/accounts/:id', (req, res) => {
    const account = ledger.getAccountById(req.params.id);
    if (!account) {
      res.status(404).json({ error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' } });
      return;
    }
    res.json({ account });
  });

  router.patch('/accounts/:id', (req: AuthenticatedRequest, res, next) => {
    try {
      const expectedVersion =
        req.headers['x-expected-version'] !== undefined
          ? Number(req.headers['x-expected-version'])
          : req.body?.expected_version !== undefined
            ? Number(req.body.expected_version)
            : undefined;
      const result = ledger.updateAccount(
        req.params.id,
        req.body || {},
        expectedVersion,
        req.authDeviceId || 'desktop-web',
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/accounts/:id/ledger', (req, res) => {
    const account = ledger.getAccountById(req.params.id);
    if (!account) {
      res.status(404).json({ error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' } });
      return;
    }
    const from = typeof req.query.from === 'string' ? req.query.from : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to : undefined;
    const entries = ledger.getAccountLedger(req.params.id, { from, to });
    const invoices = ledger.listInvoices({ accountId: req.params.id });
    res.json({ account, entries, invoices });
  });

  router.get('/accounts/:id/statement', async (req, res, next) => {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : `${today.slice(0, 4)}-04-01`;
      const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : today;
      const statement = ledger.getAccountStatement(req.params.id, from, to);

      if (req.query.format === 'pdf') {
        const pdf = await generateAccountStatementPdfBuffer(statement);
        const safeName = statement.account.name.replace(/[^a-zA-Z0-9_-]/g, '_');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="Statement_${safeName}_${from}_to_${to}.pdf"`);
        res.send(pdf);
        return;
      }

      res.json(statement);
    } catch (err) {
      next(err);
    }
  });

  // 6. Append-only Ledger Entries & Reversals
  router.post('/ledger/entries', (req: AuthenticatedRequest, res, next) => {
    try {
      const idempotencyKey = req.header('Idempotency-Key');
      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: '/api/v1/ledger/entries', requestBody: req.body },
        () => ({
          status: 201,
          body: ledger.createLedgerEntry(req.body || {}, req.authDeviceId || 'desktop-web'),
        }),
      );
      if (result.replayed) res.setHeader('X-Idempotent-Replay', 'true');
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  router.post('/ledger/entries/:id/reverse', (req: AuthenticatedRequest, res, next) => {
    try {
      const idempotencyKey = req.header('Idempotency-Key');
      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: `/api/v1/ledger/entries/${req.params.id}/reverse`, requestBody: req.body },
        () => ({
          status: 201,
          body: ledger.reverseLedgerEntry(req.params.id, req.body?.reason || '', req.authDeviceId || 'desktop-web'),
        }),
      );
      if (result.replayed) res.setHeader('X-Idempotent-Replay', 'true');
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  // 7. GST Invoices & PDF Generation
  router.get('/invoices', (req, res) => {
    const invoices = ledger.listInvoices({
      accountId: typeof req.query.accountId === 'string' ? req.query.accountId : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
    });
    res.json({ invoices, latest_cursor: db.getLatestCursor() });
  });

  router.post('/invoices', (req: AuthenticatedRequest, res, next) => {
    try {
      const idempotencyKey = req.header('Idempotency-Key');
      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: '/api/v1/invoices', requestBody: req.body },
        () => ({
          status: 201,
          body: ledger.createInvoice(req.body || {}, req.authDeviceId || 'desktop-web'),
        }),
      );
      if (result.replayed) res.setHeader('X-Idempotent-Replay', 'true');
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/invoices/:id', (req, res) => {
    const invoice = ledger.getInvoiceById(req.params.id);
    if (!invoice) {
      res.status(404).json({ error: { code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' } });
      return;
    }
    res.json({ invoice, settings: ledger.getSettings() });
  });

  router.post('/invoices/:id/cancel', (req: AuthenticatedRequest, res, next) => {
    try {
      const result = ledger.cancelInvoice(req.params.id, req.body?.reason || '', req.authDeviceId || 'desktop-web');
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/invoices/:id/pdf', async (req, res, next) => {
    try {
      const invoice = ledger.getInvoiceById(req.params.id);
      if (!invoice) {
        res.status(404).json({ error: { code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' } });
        return;
      }
      const settings = ledger.getSettings();
      const pdf = await generateGstInvoicePdfBuffer(invoice, settings);
      const safeNum = invoice.invoice_number.replace(/[^a-zA-Z0-9_-]/g, '-');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="HappyPharmacy_${safeNum}.pdf"`);
      res.send(pdf);
    } catch (err) {
      next(err);
    }
  });

  // 8. Dashboard, Financial Reports & WhatsApp/SMS Prep
  router.get('/dashboard', (_req, res) => {
    res.json({
      summary: ledger.getDashboardSummary(),
      latest_cursor: db.getLatestCursor(),
    });
  });

  router.get('/reports/summary', (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : `${today.slice(0, 7)}-01`;
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : today;
    res.json(ledger.getFinancialReports(from, to));
  });

  router.post('/messages/prepare', (req, res, next) => {
    try {
      const { account_id, channel, template, amount_paise, invoice_number, entry_date } = req.body || {};
      const account = ledger.getAccountById(String(account_id || ''));
      if (!account) {
        res.status(404).json({ error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' } });
        return;
      }
      const settings = ledger.getSettings();
      const prepared = buildKhataMessage({
        channel: channel === 'SMS' ? 'SMS' : 'WHATSAPP',
        template: (template as MessageTemplateType) || 'PAYMENT_REMINDER',
        shopName: settings.shop_name,
        shopPhone: settings.phone,
        upiId: settings.upi_id,
        recipientName: account.name,
        recipientPhone: account.phone,
        accountType: account.account_type,
        balancePaise: account.current_balance_paise,
        amountPaise: amount_paise ? Number(amount_paise) : undefined,
        invoiceNumber: invoice_number ? String(invoice_number) : undefined,
        entryDate: entry_date ? String(entry_date) : undefined,
      });
      res.json({ prepared });
    } catch (err) {
      next(err);
    }
  });

  // 9. Synchronization API for Android & Desktop catch-up
  router.get('/sync/bootstrap', (_req, res) => {
    const settings = ledger.getSettings();
    const accounts = ledger.listAccounts({ includeArchived: true });
    const invoices = ledger.listInvoices();
    const ledgerEntries = db.raw
      .prepare('SELECT * FROM ledger_entries ORDER BY seq_no ASC')
      .all();

    res.json({
      latest_cursor: db.getLatestCursor(),
      server_time: new Date().toISOString(),
      settings,
      accounts,
      invoices,
      ledger_entries: ledgerEntries,
    });
  });

  router.get('/sync/changes', (req: AuthenticatedRequest, res) => {
    const since = Math.max(0, Number(req.query.since || 0));
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));

    const rows = db.raw
      .prepare(
        `SELECT cursor, entity_type, entity_id, operation, payload_json, source_device_id, created_at
         FROM change_log
         WHERE cursor > ?
         ORDER BY cursor ASC
         LIMIT ?`,
      )
      .all(since, limit) as Array<{
      cursor: number;
      entity_type: string;
      entity_id: string;
      operation: 'INSERT' | 'UPDATE' | 'REVERSAL';
      payload_json: string;
      source_device_id: string;
      created_at: string;
    }>;

    const latestCursor = db.getLatestCursor();
    if (!req.authIsDesktop && req.authDeviceId) {
      const ackCursor = rows.length > 0 ? rows[rows.length - 1].cursor : since;
      db.raw
        .prepare('UPDATE paired_devices SET last_cursor = MAX(last_cursor, ?), last_seen_at = ? WHERE id = ?')
        .run(ackCursor, new Date().toISOString(), req.authDeviceId);
    }

    res.json({
      since,
      latest_cursor: latestCursor,
      has_more: rows.length === limit,
      changes: rows.map((r) => ({
        cursor: r.cursor,
        entity_type: r.entity_type,
        entity_id: r.entity_id,
        operation: r.operation,
        payload: JSON.parse(r.payload_json),
        source_device_id: r.source_device_id,
        created_at: r.created_at,
      })),
    });
  });

  /**
   * Batch offline queue flush endpoint for Android clients reconnecting after Wi-Fi loss.
   */
  router.post('/sync/push', (req: AuthenticatedRequest, res) => {
    const operations = Array.isArray(req.body?.operations) ? req.body.operations : [];
    const deviceId = req.authDeviceId || 'android-client';
    const results: Array<{
      idempotency_key: string;
      status: 'APPLIED' | 'DUPLICATE_REPLAY' | 'CONFLICT' | 'ERROR';
      http_status: number;
      data?: unknown;
      error?: string;
    }> = [];

    for (const op of operations) {
      const key = String(op.idempotency_key || '').trim();
      const opType = String(op.type || '');
      const payload = op.payload || {};

      if (!key) {
        results.push({
          idempotency_key: '',
          status: 'ERROR',
          http_status: 400,
          error: 'Each sync operation requires an idempotency_key.',
        });
        continue;
      }

      try {
        const execResult = executeWithIdempotency(
          db,
          { idempotencyKey: key, method: 'POST', path: `/api/v1/sync/push:${opType}`, requestBody: payload },
          () => {
            if (opType === 'CREATE_ACCOUNT') {
              return { status: 201, body: ledger.createAccount(payload, deviceId) };
            }
            if (opType === 'UPDATE_ACCOUNT') {
              return {
                status: 200,
                body: ledger.updateAccount(payload.id, payload, payload.expected_version, deviceId),
              };
            }
            if (opType === 'CREATE_LEDGER_ENTRY') {
              return { status: 201, body: ledger.createLedgerEntry(payload, deviceId) };
            }
            if (opType === 'REVERSE_LEDGER_ENTRY') {
              return { status: 201, body: ledger.reverseLedgerEntry(payload.entry_id, payload.reason || '', deviceId) };
            }
            if (opType === 'CREATE_INVOICE') {
              return { status: 201, body: ledger.createInvoice(payload, deviceId) };
            }
            throw Object.assign(new Error(`Unsupported sync operation type: ${opType}`), { status: 400 });
          },
        );

        results.push({
          idempotency_key: key,
          status: execResult.replayed ? 'DUPLICATE_REPLAY' : 'APPLIED',
          http_status: execResult.status,
          data: execResult.body,
        });
      } catch (err) {
        const httpErr = err as HttpError;
        results.push({
          idempotency_key: key,
          status: httpErr.status === 409 ? 'CONFLICT' : 'ERROR',
          http_status: httpErr.status || 400,
          data: httpErr.details,
          error: httpErr.message,
        });
      }
    }

    res.json({
      latest_cursor: db.getLatestCursor(),
      results,
    });
  });

  // 10. Existing Android Database Migration (JSON & SQLite .db)
  router.get('/migration/runs', (_req, res) => {
    res.json({ runs: migration.listRuns() });
  });

  router.post('/migration/analyze', upload.single('file'), (req, res, next) => {
    try {
      let buffer: Buffer;
      let filename = 'android-export.json';

      if (req.file) {
        buffer = req.file.buffer;
        filename = req.file.originalname || filename;
      } else if (req.body && req.body.json_data) {
        const text = typeof req.body.json_data === 'string' ? req.body.json_data : JSON.stringify(req.body.json_data);
        buffer = Buffer.from(text, 'utf8');
        filename = req.body.filename || 'android-export.json';
      } else {
        res.status(400).json({
          error: { code: 'FILE_REQUIRED', message: 'Upload an Android SQLite (.db) or JSON backup file to analyze.' },
        });
        return;
      }

      const analysis = migration.analyzeUpload({ buffer, filename });
      res.json({ analysis });
    } catch (err) {
      next(err);
    }
  });

  router.post('/migration/commit', async (req, res, next) => {
    try {
      const { run_id, resolutions, backup_passphrase } = req.body || {};
      const summary = await migration.commitMigration({
        runId: String(run_id || ''),
        resolutions: resolutions || {},
        backupPassphrase: String(backup_passphrase || ''),
      });
      res.json({ summary });
    } catch (err) {
      next(err);
    }
  });

  // 11. Local Encrypted Backup & Recovery
  router.get('/backups', (_req, res) => {
    res.json({
      backups: backups.listBackups(),
      backups_dir: config.backupsDir,
      auto_backup_enabled: Boolean(config.autoBackupPassphrase && config.autoBackupPassphrase.length >= 6),
      auto_backup_hour: config.autoBackupHour,
    });
  });

  router.post('/backups/create', async (req, res, next) => {
    try {
      const passphrase = String(req.body?.passphrase || '');
      const record = await backups.createEncryptedBackup(passphrase, 'MANUAL');
      res.status(201).json({ backup: record });
    } catch (err) {
      next(err);
    }
  });

  router.get('/backups/:id/download', (req, res, next) => {
    try {
      const { record, filePath } = backups.getBackupFilePath(req.params.id);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${record.filename}"`);
      res.sendFile(filePath);
    } catch (err) {
      next(err);
    }
  });

  router.post('/backups/:id/verify', (req, res, next) => {
    try {
      const passphrase = String(req.body?.passphrase || '');
      const { filePath } = backups.getBackupFilePath(req.params.id);
      const envelope = fs.readFileSync(filePath);
      const result = backups.verifyBackupBuffer(envelope, passphrase, req.params.id);
      res.json({ verification: result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/backups/restore', upload.single('file'), async (req, res, next) => {
    try {
      const passphrase = String(req.body?.passphrase || '');
      let envelope: Buffer;

      if (req.file) {
        envelope = req.file.buffer;
      } else if (req.body?.backup_id) {
        const { filePath } = backups.getBackupFilePath(String(req.body.backup_id));
        envelope = fs.readFileSync(filePath);
      } else {
        res.status(400).json({
          error: { code: 'BACKUP_REQUIRED', message: 'Provide an encrypted .hpkbak file or select an existing backup.' },
        });
        return;
      }

      const result = await backups.restoreFromBuffer(envelope, passphrase);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Centralized error handler
  router.use((err: HttpError, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('[API Error]', err);
    }
    res.status(status).json({
      error: {
        code: err.code || 'INTERNAL_ERROR',
        message: err.message || 'An unexpected server error occurred.',
        ...(err.details ? { details: err.details } : {}),
      },
    });
  });

  return router;
}
