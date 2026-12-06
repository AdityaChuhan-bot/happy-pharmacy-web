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
import {
  isoDateFromMs,
  mapAndroidPaymentMethodToWeb,
  mapAndroidTransactionTypeToWeb,
  toAndroidAccountDto,
  toAndroidBackupMetadataDto,
  toAndroidInvoiceWithItemsDto,
  toAndroidSettingsDto,
  toAndroidTransactionDto,
  type AndroidAccountDto,
  type AndroidInvoiceWithItemsDto,
  type AndroidLedgerTransactionDto,
} from './androidCompat';
import { buildKhataMessage, type MessageTemplateType } from '../src/shared/messaging';
import type { Account, AccountType, Invoice, LedgerEntry, NetworkInfo, PairedDevice } from '../src/shared/types';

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

  const getNextInvoiceSequence = (): number => {
    const row = db.raw
      .prepare('SELECT COALESCE(MAX(last_number), 0) AS n FROM invoice_sequences')
      .get() as { n: number };
    return (row?.n || 0) + 1;
  };

  const loadAndroidTransactionById = (entryId: string, serverRevision: number): AndroidLedgerTransactionDto | null => {
    const row = db.raw
      .prepare(
        `SELECT le.*, a.account_type AS _account_type, i.invoice_number AS invoice_number,
          EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id) AS _is_reversed
         FROM ledger_entries le
         JOIN accounts a ON a.id = le.account_id
         LEFT JOIN invoices i ON i.id = le.invoice_id
         WHERE le.id = ?`,
      )
      .get(entryId) as (LedgerEntry & { _account_type: AccountType; _is_reversed: number }) | undefined;
    if (!row) return null;
    const { _account_type, _is_reversed, ...entry } = row;
    return toAndroidTransactionDto(
      { ...entry, is_reversed: Boolean(_is_reversed) },
      _account_type,
      serverRevision,
    );
  };

  const loadAndroidInvoiceWithItems = (invoiceId: string, serverRevision: number): AndroidInvoiceWithItemsDto | null => {
    const inv = ledger.getInvoiceById(invoiceId);
    if (!inv) return null;
    const account = ledger.getAccountById(inv.account_id);
    const invEntry = db.raw
      .prepare("SELECT id FROM ledger_entries WHERE invoice_id = ? AND entry_type = 'INVOICE' ORDER BY seq_no ASC LIMIT 1")
      .get(invoiceId) as { id: string } | undefined;
    const revEntry = db.raw
      .prepare("SELECT id FROM ledger_entries WHERE invoice_id = ? AND entry_type = 'REVERSAL' ORDER BY seq_no DESC LIMIT 1")
      .get(invoiceId) as { id: string } | undefined;
    return toAndroidInvoiceWithItemsDto(inv, serverRevision, {
      account,
      ledgerTransactionId: invEntry?.id ?? null,
      reversalTransactionId: revEntry?.id ?? null,
    });
  };

  // 1. Unauthenticated liveness & pairing claim + desktop loopback session bootstrap
  router.get('/health', (_req, res) => {
    const nowMs = Date.now();
    res.json({
      status: 'ok',
      app: 'Happy Pharmacy Khata',
      server_time: new Date(nowMs).toISOString(),
      https_enabled: config.enableLocalHttps,
      latest_cursor: db.getLatestCursor(),
      // Android HealthResponseDto contract (DesktopDiscoveryManager.EXPECTED_SERVICE_ID)
      service: 'happy-pharmacy-khata',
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
  router.get('/settings', (req: AuthenticatedRequest, res) => {
    const settings = ledger.getSettings();
    if (!req.authIsDesktop) {
      res.json(toAndroidSettingsDto(settings, getNextInvoiceSequence(), db.getLatestCursor()));
      return;
    }
    res.json({ settings });
  });

  router.put('/settings', (req: AuthenticatedRequest, res, next) => {
    try {
      const body = req.body || {};
      const expectedVersion =
        req.headers['x-expected-version'] !== undefined
          ? Number(req.headers['x-expected-version'])
          : body.expectedVersion !== undefined
            ? Number(body.expectedVersion)
            : body.expected_version !== undefined
              ? Number(body.expected_version)
              : undefined;

      const isAndroidPayload = !req.authIsDesktop || body.businessName !== undefined;
      const patch = isAndroidPayload
        ? {
            shop_name: body.businessName ?? body.shop_name,
            address: body.addressLine1 ?? body.address,
            city: body.addressLine2 ?? body.city,
            phone: body.phone,
            gstin: body.gstin,
            dl_number_1: body.drugLicenceNo ?? body.dl_number_1,
            invoice_prefix: body.invoicePrefix ?? body.invoice_prefix,
            upi_id: body.upiId ?? body.upi_id,
            terms_text: body.termsText ?? body.terms_text,
            tagline: body.footerGreeting ?? body.tagline,
          }
        : body;

      const result = ledger.updateSettings(patch, expectedVersion, req.authDeviceId || 'desktop-web');
      if (!req.authIsDesktop) {
        res.json(toAndroidSettingsDto(result.settings, getNextInvoiceSequence(), result.cursor));
        return;
      }
      res.json(result);
    } catch (err) {
      const httpErr = err as HttpError;
      if (!req.authIsDesktop && httpErr.status === 409) {
        const current = ledger.getSettings();
        httpErr.details = {
          ...(typeof httpErr.details === 'object' && httpErr.details ? httpErr.details : {}),
          serverRecord: toAndroidSettingsDto(current, getNextInvoiceSequence(), db.getLatestCursor()),
        };
      }
      next(err);
    }
  });

  // 5. Accounts (Customers & Suppliers)
  router.get('/accounts', (req: AuthenticatedRequest, res) => {
    const rawType =
      typeof req.query.category === 'string'
        ? req.query.category.toUpperCase()
        : typeof req.query.type === 'string'
          ? req.query.type.toUpperCase()
          : undefined;
    const type: AccountType | undefined =
      rawType === 'CUSTOMER' || rawType === 'SUPPLIER' ? rawType : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const dueOnly = req.query.dueOnly === 'true' || req.query.dueOnly === '1';
    const includeArchived = req.query.includeArchived === 'true' || !req.authIsDesktop;
    const accounts = ledger.listAccounts({ type, q, dueOnly, includeArchived });
    const latestCursor = db.getLatestCursor();

    res.json({
      accounts,
      latest_cursor: latestCursor,
      // Android AccountsPageResponseDto fields
      items: accounts.map((a) => toAndroidAccountDto(a, latestCursor)),
      nextCursor: null,
      hasMore: false,
    });
  });

  router.post('/accounts', (req: AuthenticatedRequest, res, next) => {
    try {
      const body = req.body || {};
      const idempotencyKey = req.header('Idempotency-Key') || body.idempotencyKey;
      const isAndroid = !req.authIsDesktop || body.category !== undefined;
      const normalizedInput = isAndroid
        ? {
            id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined,
            account_type: (String(body.category || body.account_type || 'CUSTOMER').toUpperCase() as AccountType),
            name: body.name,
            phone: body.phone || '',
            address: body.address || '',
            gstin: body.gstin || '',
            notes: body.notes || '',
            opening_balance_paise: body.opening_balance_paise || 0,
            legacy_android_id: typeof body.id === 'string' ? body.id : null,
          }
        : body;

      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: '/api/v1/accounts', requestBody: body },
        () => {
          // If client-supplied ID already exists (idempotent retry across restarts), return existing account cleanly
          if (normalizedInput.id) {
            const existing = ledger.getAccountById(normalizedInput.id);
            if (existing) {
              const cur = db.getLatestCursor();
              return {
                status: 200,
                body: isAndroid
                  ? { account: toAndroidAccountDto(existing, cur), serverRevision: cur }
                  : { account: existing, cursor: cur },
              };
            }
          }
          const created = ledger.createAccount(normalizedInput, req.authDeviceId || 'desktop-web');
          return {
            status: 201,
            body: isAndroid
              ? { account: toAndroidAccountDto(created.account, created.cursor), serverRevision: created.cursor }
              : created,
          };
        },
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

  const handleUpdateAccount = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = req.body || {};
      const expectedVersion =
        req.headers['x-expected-version'] !== undefined
          ? Number(req.headers['x-expected-version'])
          : body.expectedVersion !== undefined
            ? Number(body.expectedVersion)
            : body.expected_version !== undefined
              ? Number(body.expected_version)
              : undefined;
      const isAndroid = !req.authIsDesktop || body.expectedVersion !== undefined || body.isActive !== undefined;
      const patch = isAndroid
        ? {
            name: body.name,
            phone: body.phone,
            address: body.address,
            gstin: body.gstin,
            notes: body.notes,
            is_archived: body.isActive !== undefined ? (body.isActive ? 0 : 1) : body.is_archived,
          }
        : body;

      const result = ledger.updateAccount(
        req.params.id,
        patch,
        expectedVersion,
        req.authDeviceId || 'desktop-web',
      );
      if (isAndroid) {
        res.json({
          account: toAndroidAccountDto(result.account, result.cursor),
          serverRevision: result.cursor,
        });
        return;
      }
      res.json(result);
    } catch (err) {
      const httpErr = err as HttpError;
      if (!req.authIsDesktop && httpErr.status === 409) {
        const current = ledger.getAccountById(req.params.id);
        if (current) {
          httpErr.details = {
            ...(typeof httpErr.details === 'object' && httpErr.details ? httpErr.details : {}),
            serverRecord: toAndroidAccountDto(current, db.getLatestCursor()),
          };
        }
      }
      next(err);
    }
  };

  router.patch('/accounts/:id', handleUpdateAccount);
  router.put('/accounts/:id', handleUpdateAccount);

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

  // 6b. Android Ledger Transactions & Reversals (/api/v1/ledger/transactions)
  router.get('/ledger/transactions', (req, res) => {
    const accountId = typeof req.query.accountId === 'string' && req.query.accountId ? req.query.accountId : null;
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (accountId) {
      clauses.push('le.account_id = ?');
      params.push(accountId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.raw
      .prepare(
        `SELECT le.*, a.account_type AS _account_type, i.invoice_number AS invoice_number,
          EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id) AS _is_reversed
         FROM ledger_entries le
         JOIN accounts a ON a.id = le.account_id
         LEFT JOIN invoices i ON i.id = le.invoice_id
         ${where}
         ORDER BY le.seq_no DESC
         LIMIT ?`,
      )
      .all(...params, limit) as Array<LedgerEntry & { _account_type: AccountType; _is_reversed: number }>;

    const latestCursor = db.getLatestCursor();
    res.json({
      items: rows.map(({ _account_type, _is_reversed, ...entry }) =>
        toAndroidTransactionDto({ ...entry, is_reversed: Boolean(_is_reversed) }, _account_type, latestCursor),
      ),
      nextCursor: null,
      hasMore: false,
    });
  });

  router.post('/ledger/transactions', (req: AuthenticatedRequest, res, next) => {
    try {
      const body = req.body || {};
      const idempotencyKey = req.header('Idempotency-Key') || body.idempotencyKey;
      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: '/api/v1/ledger/transactions', requestBody: body },
        () => {
          const accountId = String(body.accountId || body.account_id || '').trim();
          const account = ledger.getAccountById(accountId);
          if (!account) {
            throw Object.assign(new Error('Account not found.'), { status: 404, code: 'ACCOUNT_NOT_FOUND' });
          }
          const mappedType = mapAndroidTransactionTypeToWeb(String(body.type || ''), account.account_type);
          const created = ledger.createLedgerEntry(
            {
              id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined,
              account_id: accountId,
              entry_type: mappedType.entry_type,
              direction: mappedType.direction,
              amount_paise: Number(body.amountPaise ?? body.amount_paise ?? 0),
              payment_mode: mapAndroidPaymentMethodToWeb(body.paymentMethod ?? body.payment_mode),
              entry_date: isoDateFromMs(body.transactionDateMs),
              notes: String(body.description || body.notes || ''),
              legacy_android_id: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
            },
            req.authDeviceId || 'android-client',
          );
          const dto = toAndroidTransactionDto(created.entry, created.account.account_type, created.cursor, {
            idempotencyKey: body.idempotencyKey || created.entry.id,
          });
          return {
            status: 201,
            body: {
              transaction: dto,
              accountBalancePaise: created.account.current_balance_paise,
              serverRevision: created.cursor,
            },
          };
        },
      );
      if (result.replayed) res.setHeader('X-Idempotent-Replay', 'true');
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  router.post('/ledger/transactions/:id/reverse', (req: AuthenticatedRequest, res, next) => {
    try {
      const body = req.body || {};
      const idempotencyKey = req.header('Idempotency-Key') || body.idempotencyKey;
      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: `/api/v1/ledger/transactions/${req.params.id}/reverse`, requestBody: body },
        () => {
          const rev = ledger.reverseLedgerEntry(
            req.params.id,
            String(body.reason || 'Reversed from Android'),
            req.authDeviceId || 'android-client',
            typeof body.reversalId === 'string' ? body.reversalId : undefined,
          );
          let finalBalance = rev.account.current_balance_paise;
          let finalCursor = rev.cursor;
          let correctedDto: AndroidLedgerTransactionDto | null = null;

          if (body.correctedAmountPaise && Number(body.correctedAmountPaise) > 0) {
            const origRow = db.raw
              .prepare('SELECT * FROM ledger_entries WHERE id = ?')
              .get(req.params.id) as LedgerEntry | undefined;
            if (origRow) {
              const corrected = ledger.createLedgerEntry(
                {
                  id: typeof body.correctedTransactionId === 'string' ? body.correctedTransactionId : undefined,
                  account_id: origRow.account_id,
                  entry_type: origRow.entry_type === 'PAYMENT' ? 'PAYMENT' : origRow.direction === 'DR' ? 'DEBIT' : 'CREDIT',
                  direction: origRow.direction,
                  amount_paise: Number(body.correctedAmountPaise),
                  payment_mode: origRow.payment_mode,
                  entry_date: origRow.entry_date,
                  notes: String(body.correctedDescription || origRow.notes || 'Corrected entry'),
                },
                req.authDeviceId || 'android-client',
              );
              finalBalance = corrected.account.current_balance_paise;
              finalCursor = corrected.cursor;
              correctedDto = toAndroidTransactionDto(corrected.entry, corrected.account.account_type, corrected.cursor);
            }
          }

          const originalDto =
            loadAndroidTransactionById(req.params.id, finalCursor) ||
            toAndroidTransactionDto(rev.reversal, rev.account.account_type, finalCursor);
          const reversalDto = toAndroidTransactionDto(rev.reversal, rev.account.account_type, finalCursor, {
            reversalReason: String(body.reason || ''),
          });

          return {
            status: 201,
            body: {
              originalTransaction: { ...originalDto, isReversed: true, reversalReason: String(body.reason || '') },
              reversalTransaction: reversalDto,
              correctedTransaction: correctedDto,
              accountBalancePaise: finalBalance,
              auditLog: null,
              serverRevision: finalCursor,
            },
          };
        },
      );
      if (result.replayed) res.setHeader('X-Idempotent-Replay', 'true');
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  // 7. GST Invoices & PDF Generation
  router.get('/invoices', (req: AuthenticatedRequest, res) => {
    const invoices = ledger.listInvoices({
      accountId: typeof req.query.accountId === 'string' ? req.query.accountId : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      q: typeof req.query.search === 'string' ? req.query.search : typeof req.query.q === 'string' ? req.query.q : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
    });
    const latestCursor = db.getLatestCursor();
    if (!req.authIsDesktop) {
      const items = invoices
        .map((inv) => loadAndroidInvoiceWithItems(inv.id, latestCursor))
        .filter((x): x is AndroidInvoiceWithItemsDto => x !== null);
      res.json({ items, nextCursor: null, hasMore: false });
      return;
    }
    res.json({ invoices, latest_cursor: latestCursor });
  });

  router.post('/invoices', (req: AuthenticatedRequest, res, next) => {
    try {
      const body = req.body || {};
      const idempotencyKey = req.header('Idempotency-Key') || body.idempotencyKey;
      const isAndroid = !req.authIsDesktop || body.patientName !== undefined;

      const result = executeWithIdempotency<unknown>(
        db,
        { idempotencyKey, method: 'POST', path: '/api/v1/invoices', requestBody: body },
        () => {
          if (!isAndroid) {
            return {
              status: 201,
              body: ledger.createInvoice(body, req.authDeviceId || 'desktop-web'),
            };
          }

          const androidItems = Array.isArray(body.items) ? body.items : [];
          const mappedItems = androidItems.map((it: Record<string, unknown>) => ({
            description: String(it.productName || it.description || 'Medicine'),
            hsn_code: String(it.hsnCode || it.hsn_code || '3004'),
            quantity: Number(it.quantity || 1),
            unit: String(it.packSize || it.unit || 'Nos'),
            rate_paise: Number(it.mrpPaise ?? it.rate_paise ?? 0),
            discount_bps: Number(it.discountBps ?? it.discount_bps ?? 0),
            gst_rate_bps: Number(it.sgstBps ?? 0) + Number(it.cgstBps ?? 0),
          }));

          const customerAccountId =
            typeof body.customerAccountId === 'string' && body.customerAccountId.trim()
              ? body.customerAccountId.trim()
              : undefined;

          const created = ledger.createInvoice(
            {
              id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined,
              ledger_entry_id:
                typeof body.ledgerTransactionId === 'string' && body.ledgerTransactionId.trim()
                  ? body.ledgerTransactionId.trim()
                  : undefined,
              legacy_android_id: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
              account_id: customerAccountId,
              new_customer: customerAccountId
                ? undefined
                : {
                    name: String(body.patientName || 'Walk-in Customer').trim(),
                    phone: String(body.patientPhone || '').trim(),
                    address: String(body.patientAddress || '').trim(),
                  },
              invoice_date: isoDateFromMs(body.invoiceDateMs),
              provisional_number: body.provisionalNumber ?? null,
              items: mappedItems,
              paid_paise: body.postToCustomerKhata ? 0 : undefined,
              notes: String(body.remark || body.notes || ''),
            },
            req.authDeviceId || 'android-client',
          );

          const invDto = loadAndroidInvoiceWithItems(created.invoice.id, created.cursor)!;
          const linkedTxn = invDto.invoice.ledgerTransactionId
            ? loadAndroidTransactionById(invDto.invoice.ledgerTransactionId, created.cursor)
            : null;

          return {
            status: 201,
            body: {
              invoice: invDto,
              linkedTransaction: linkedTxn,
              updatedCustomerBalancePaise: created.account.current_balance_paise,
              serverRevision: created.cursor,
            },
          };
        },
      );
      if (result.replayed) res.setHeader('X-Idempotent-Replay', 'true');
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/invoices/:id', (req: AuthenticatedRequest, res) => {
    const invoice = ledger.getInvoiceById(req.params.id);
    if (!invoice) {
      res.status(404).json({ error: { code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' } });
      return;
    }
    if (!req.authIsDesktop) {
      res.json(loadAndroidInvoiceWithItems(invoice.id, db.getLatestCursor()));
      return;
    }
    res.json({ invoice, settings: ledger.getSettings() });
  });

  router.post('/invoices/:id/cancel', (req: AuthenticatedRequest, res, next) => {
    try {
      const result = ledger.cancelInvoice(req.params.id, req.body?.reason || '', req.authDeviceId || 'desktop-web');
      if (!req.authIsDesktop) {
        const invDto = loadAndroidInvoiceWithItems(result.invoice.id, result.cursor)!;
        const revTxn = invDto.invoice.reversalTransactionId
          ? loadAndroidTransactionById(invDto.invoice.reversalTransactionId, result.cursor)
          : null;
        const acct = ledger.getAccountById(result.invoice.account_id);
        res.json({
          invoice: invDto,
          reversalTransaction: revTxn,
          updatedCustomerBalancePaise: acct?.current_balance_paise ?? null,
          serverRevision: result.cursor,
        });
        return;
      }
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
    const rawSince = req.query.sinceCursor ?? req.query.since ?? 0;
    const since = Math.max(0, Number(rawSince) || 0);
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
    const nextCursor = rows.length > 0 ? rows[rows.length - 1].cursor : Math.max(since, latestCursor);
    const hasMore = rows.length === limit && nextCursor < latestCursor;

    if (!req.authIsDesktop && req.authDeviceId) {
      db.raw
        .prepare('UPDATE paired_devices SET last_cursor = MAX(last_cursor, ?), last_seen_at = ? WHERE id = ?')
        .run(nextCursor, new Date().toISOString(), req.authDeviceId);
    }

    // Build Android SyncChangesResponseDto collections
    const accountIds = new Set<string>();
    const entryIds = new Set<string>();
    const invoiceIds = new Set<string>();
    let includeSettings = since === 0;

    if (since === 0) {
      for (const a of ledger.listAccounts({ includeArchived: true })) accountIds.add(a.id);
      const allEntries = db.raw.prepare('SELECT id FROM ledger_entries ORDER BY seq_no ASC').all() as Array<{ id: string }>;
      for (const e of allEntries) entryIds.add(e.id);
      for (const inv of ledger.listInvoices()) invoiceIds.add(inv.id);
    } else {
      for (const r of rows) {
        if (r.entity_type === 'ACCOUNT') accountIds.add(r.entity_id);
        if (r.entity_type === 'LEDGER_ENTRY') {
          entryIds.add(r.entity_id);
          const parsed = JSON.parse(r.payload_json) as { account?: { id?: string } };
          if (parsed?.account?.id) accountIds.add(parsed.account.id);
        }
        if (r.entity_type === 'INVOICE') {
          invoiceIds.add(r.entity_id);
          const parsed = JSON.parse(r.payload_json) as { account?: { id?: string } };
          if (parsed?.account?.id) accountIds.add(parsed.account.id);
          const linkedEntries = db.raw
            .prepare('SELECT id FROM ledger_entries WHERE invoice_id = ?')
            .all(r.entity_id) as Array<{ id: string }>;
          for (const le of linkedEntries) entryIds.add(le.id);
        }
        if (r.entity_type === 'SETTINGS') includeSettings = true;
      }
    }

    const androidAccounts: AndroidAccountDto[] = [];
    for (const id of accountIds) {
      const a = ledger.getAccountById(id);
      if (a) androidAccounts.push(toAndroidAccountDto(a, nextCursor));
    }

    const androidTransactions: AndroidLedgerTransactionDto[] = [];
    for (const id of entryIds) {
      const t = loadAndroidTransactionById(id, nextCursor);
      if (t) androidTransactions.push(t);
    }

    const androidInvoices: AndroidInvoiceWithItemsDto[] = [];
    for (const id of invoiceIds) {
      const inv = loadAndroidInvoiceWithItems(id, nextCursor);
      if (inv) androidInvoices.push(inv);
    }

    const androidSettings = includeSettings
      ? toAndroidSettingsDto(ledger.getSettings(), getNextInvoiceSequence(), nextCursor)
      : null;

    res.json({
      // Web fields
      since,
      latest_cursor: latestCursor,
      has_more: hasMore,
      changes: rows.map((r) => ({
        cursor: r.cursor,
        entity_type: r.entity_type,
        entity_id: r.entity_id,
        operation: r.operation,
        payload: JSON.parse(r.payload_json),
        source_device_id: r.source_device_id,
        created_at: r.created_at,
      })),
      // Android SyncChangesResponseDto fields
      fromCursor: since,
      nextCursor,
      hasMore,
      accounts: androidAccounts,
      transactions: androidTransactions,
      invoices: androidInvoices,
      settings: androidSettings,
      auditLogs: [],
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

  // 10b. Android Resumable Migration & Reconciliation API (/api/v1/migration/preflight|batch|finalize)
  const computeDesktopMigrationTotals = () => {
    const accounts = ledger.listAccounts({ includeArchived: true });
    let customerReceivablePaise = 0;
    let supplierPayablePaise = 0;
    for (const a of accounts) {
      if (a.account_type === 'CUSTOMER') customerReceivablePaise += a.current_balance_paise;
      if (a.account_type === 'SUPPLIER') supplierPayablePaise += a.current_balance_paise;
    }
    const txnCount = (db.raw.prepare('SELECT COUNT(*) AS c FROM ledger_entries').get() as { c: number }).c;
    const invCount = (db.raw.prepare('SELECT COUNT(*) AS c FROM invoices').get() as { c: number }).c;
    return {
      customerReceivablePaise,
      supplierPayablePaise,
      accountCount: accounts.length,
      transactionCount: txnCount,
      invoiceCount: invCount,
    };
  };

  router.post('/migration/preflight', (req, res) => {
    const body = req.body || {};
    const existingAccounts = ledger.listAccounts({ includeArchived: true });
    const existingById = new Map(existingAccounts.map((a) => [a.id, a]));
    const existingByPhone = new Map(
      existingAccounts.filter((a) => a.phone.trim()).map((a) => [`${a.account_type}:${a.phone.replace(/\D/g, '').slice(-10)}`, a]),
    );

    const duplicateAccounts: Array<{ entityType: string; localId: string; desktopId: string | null; displayLabel: string; reason: string }> = [];
    for (const ak of Array.isArray(body.accountKeys) ? body.accountKeys : []) {
      const byId = existingById.get(String(ak.id || ''));
      const normPhone = String(ak.phone || '').replace(/\D/g, '').slice(-10);
      const byPhone = normPhone.length === 10 ? existingByPhone.get(`${ak.category}:${normPhone}`) : undefined;
      const match = byId || byPhone;
      if (match) {
        duplicateAccounts.push({
          entityType: 'ACCOUNT',
          localId: String(ak.id || ''),
          desktopId: match.id,
          displayLabel: String(ak.name || match.name),
          reason: byId ? 'Matching account ID already on desktop' : 'Matching phone number already on desktop',
        });
      }
    }

    const existingTxnKeys = new Set(
      (db.raw.prepare('SELECT id, legacy_android_id FROM ledger_entries').all() as Array<{ id: string; legacy_android_id: string | null }>)
        .flatMap((r) => [r.id, ...(r.legacy_android_id ? [r.legacy_android_id] : [])]),
    );
    const duplicateTransactionKeys = (Array.isArray(body.transactionIdempotencyKeys) ? body.transactionIdempotencyKeys : [])
      .map(String)
      .filter((k: string) => existingTxnKeys.has(k));

    const existingInvNums = new Set(
      (db.raw.prepare('SELECT invoice_number FROM invoices').all() as Array<{ invoice_number: string }>).map(
        (r) => r.invoice_number,
      ),
    );
    const duplicateInvoiceNumbers = (Array.isArray(body.invoiceKeys) ? body.invoiceKeys : [])
      .map((ik: Record<string, unknown>) => String(ik.invoiceNumber || ''))
      .filter((n: string) => n && existingInvNums.has(n));

    res.json({
      duplicateAccounts,
      duplicateTransactionKeys,
      duplicateInvoiceNumbers,
      conflictingAccounts: [],
      recommendedActions:
        duplicateAccounts.length > 0 ? ['Existing desktop accounts will be preserved without duplicates.'] : [],
      canProceed: true,
    });
  });

  router.post('/migration/batch', (req: AuthenticatedRequest, res, next) => {
    try {
      const body = req.body || {};
      const idempotencyKey = req.header('Idempotency-Key') || body.chunkIdempotencyKey;
      const batchIndex = Number(body.batchIndex || 0);
      const deviceId = req.authDeviceId || 'android-migration';

      const result = executeWithIdempotency(
        db,
        { idempotencyKey, method: 'POST', path: '/api/v1/migration/batch', requestBody: { migrationBatchId: body.migrationBatchId, batchIndex } },
        () => {
          let importedCount = 0;
          let skippedCount = 0;

          if (body.settings && typeof body.settings === 'object') {
            const s = body.settings as Record<string, unknown>;
            ledger.updateSettings(
              {
                shop_name: String(s.businessName || 'Happy Pharmacy'),
                address: String(s.addressLine1 || ''),
                city: String(s.addressLine2 || ''),
                phone: String(s.phone || ''),
                gstin: String(s.gstin || ''),
                dl_number_1: String(s.drugLicenceNo || ''),
                invoice_prefix: String(s.invoicePrefix || 'HP'),
                upi_id: String(s.upiId || ''),
                terms_text: String(s.termsText || ''),
                tagline: String(s.footerGreeting || ''),
              },
              undefined,
              deviceId,
            );
            importedCount++;
          }

          for (const acct of Array.isArray(body.accounts) ? body.accounts : []) {
            const id = String(acct.id || '').trim();
            if (id && ledger.getAccountById(id)) {
              skippedCount++;
              continue;
            }
            ledger.createAccount(
              {
                id: id || undefined,
                account_type: (String(acct.category || 'CUSTOMER').toUpperCase() as AccountType),
                name: String(acct.name || 'Unnamed Account'),
                phone: String(acct.phone || ''),
                address: String(acct.address || ''),
                gstin: String(acct.gstin || ''),
                notes: String(acct.notes || ''),
                opening_balance_paise: 0,
                legacy_android_id: id || null,
              },
              deviceId,
            );
            importedCount++;
          }

          for (const txn of Array.isArray(body.transactions) ? body.transactions : []) {
            const id = String(txn.id || '').trim();
            const idem = String(txn.idempotencyKey || id).trim();
            const exists = db.raw
              .prepare('SELECT id FROM ledger_entries WHERE id = ? OR legacy_android_id = ?')
              .get(id, idem);
            if (exists) {
              skippedCount++;
              continue;
            }
            const account = ledger.getAccountById(String(txn.accountId || ''));
            if (!account) {
              skippedCount++;
              continue;
            }
            const amountPaise = Math.abs(Number(txn.amountPaise || 0));
            if (amountPaise <= 0) {
              skippedCount++;
              continue;
            }
            const mapped = mapAndroidTransactionTypeToWeb(String(txn.type || ''), account.account_type);
            ledger.createLedgerEntry(
              {
                id: id || undefined,
                account_id: account.id,
                entry_type: mapped.entry_type,
                direction: mapped.direction,
                amount_paise: amountPaise,
                payment_mode: mapAndroidPaymentMethodToWeb(txn.paymentMethod),
                entry_date: isoDateFromMs(txn.transactionDateMs),
                notes: String(txn.description || ''),
                legacy_android_id: idem || null,
              },
              deviceId,
            );
            importedCount++;
          }

          for (const invWrap of Array.isArray(body.invoices) ? body.invoices : []) {
            const inv = invWrap?.invoice;
            const items = Array.isArray(invWrap?.items) ? invWrap.items : [];
            if (!inv || items.length === 0) {
              skippedCount++;
              continue;
            }
            const invId = String(inv.id || '').trim();
            const exists = db.raw.prepare('SELECT id FROM invoices WHERE id = ?').get(invId);
            if (exists) {
              skippedCount++;
              continue;
            }
            ledger.createInvoice(
              {
                id: invId || undefined,
                legacy_android_id: String(inv.idempotencyKey || invId || '') || null,
                account_id: inv.customerAccountId || undefined,
                new_customer: inv.customerAccountId
                  ? undefined
                  : {
                      name: String(inv.patientName || 'Customer'),
                      phone: String(inv.patientPhone || ''),
                      address: String(inv.patientAddress || ''),
                    },
                invoice_date: isoDateFromMs(inv.invoiceDateMs),
                provisional_number: inv.provisionalNumber ?? null,
                items: items.map((it: Record<string, unknown>) => ({
                  description: String(it.productName || 'Medicine'),
                  hsn_code: String(it.hsnCode || '3004'),
                  quantity: Math.max(1, Number(it.quantity || 1)),
                  unit: String(it.packSize || 'Nos'),
                  rate_paise: Number(it.mrpPaise || 0),
                  discount_bps: Number(it.discountBps || 0),
                  gst_rate_bps: Number(it.sgstBps || 0) + Number(it.cgstBps || 0),
                })),
                paid_paise: inv.postedToLedger ? 0 : undefined,
                notes: String(inv.remark || ''),
              },
              deviceId,
            );
            importedCount++;
          }

          return {
            status: 200,
            body: {
              batchIndex,
              importedCount,
              skippedCount,
              conflictCount: 0,
              acknowledgedBatches: [batchIndex],
            },
          };
        },
      );
      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  router.post('/migration/finalize', (req, res) => {
    const body = req.body || {};
    const beforeLocalTotals = body.localTotals || {
      customerReceivablePaise: 0,
      supplierPayablePaise: 0,
      accountCount: 0,
      transactionCount: 0,
      invoiceCount: 0,
    };
    const afterDesktopTotals = computeDesktopMigrationTotals();
    const exactBalanceMatch =
      afterDesktopTotals.customerReceivablePaise === beforeLocalTotals.customerReceivablePaise &&
      afterDesktopTotals.supplierPayablePaise === beforeLocalTotals.supplierPayablePaise;

    res.json({
      migrationBatchId: String(body.migrationBatchId || ''),
      imported: {
        accounts: afterDesktopTotals.accountCount,
        transactions: afterDesktopTotals.transactionCount,
        invoices: afterDesktopTotals.invoiceCount,
      },
      skipped: { accounts: 0, transactions: 0, invoices: 0 },
      conflicts: [],
      beforeLocalTotals,
      afterDesktopTotals,
      exactBalanceMatch,
      newSyncCursor: db.getLatestCursor(),
    });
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

  router.get('/backups/metadata', (_req, res) => {
    const totals = computeDesktopMigrationTotals();
    const recordCount = totals.accountCount + totals.transactionCount + totals.invoiceCount;
    res.json({
      items: backups.listBackups().map((b) => toAndroidBackupMetadataDto(b, recordCount)),
    });
  });

  router.post('/backups/trigger', async (req, res, next) => {
    try {
      const passphrase =
        config.autoBackupPassphrase && config.autoBackupPassphrase.length >= 6
          ? config.autoBackupPassphrase
          : security.desktopId;
      const record = await backups.createEncryptedBackup(passphrase, 'MANUAL');
      const totals = computeDesktopMigrationTotals();
      const recordCount = totals.accountCount + totals.transactionCount + totals.invoiceCount;
      res.status(201).json(toAndroidBackupMetadataDto(record, recordCount));
    } catch (err) {
      next(err);
    }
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
