import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { NextFunction, Request, Response } from 'express';
import forge from 'node-forge';
import QRCode from 'qrcode';
import type { ServerConfig } from './config';
import { detectLanIpv4Addresses, isPrivateOrLoopbackIp } from './config';
import type { KhataDatabase } from './db';
import type { PairingQrPayload, PairingSessionResponse } from '../src/shared/types';

export interface LocalTlsMaterial {
  caCertPem: string;
  serverCertPem: string;
  serverKeyPem: string;
  spkiSha256Pin: string;
  visualFingerprintHex: string;
  certFingerprintSha256: string;
  regenerated: boolean;
  regenerationReason: string | null;
}

export interface AuthenticatedRequest extends Request {
  authDeviceId?: string;
  authIsDesktop?: boolean;
}

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function timingSafeEqualsHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Formats a 32-byte SHA-256 digest as 8 space-separated 4-char uppercase hex groups,
 * matching Android PinEncoding.formatDigestAsVisualHex().
 */
export function formatDigestAsVisualHex(digest: Buffer): string {
  const hex = digest.toString('hex').toUpperCase();
  const groups: string[] = [];
  for (let i = 0; i < hex.length; i += 4) {
    groups.push(hex.slice(i, i + 4));
  }
  return groups.join(' ');
}

function writeFileAtomic(filePath: string, content: string, mode: number): void {
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function hasValidCertPemBoundaries(pem: string): boolean {
  const trimmed = pem.trim();
  return trimmed.includes('-----BEGIN CERTIFICATE-----') && trimmed.includes('-----END CERTIFICATE-----');
}

function hasValidPrivateKeyPemBoundaries(pem: string): boolean {
  const trimmed = pem.trim();
  return (
    /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(trimmed) &&
    /-----END (?:RSA |EC )?PRIVATE KEY-----/.test(trimmed)
  );
}

function validateAndParseTlsMaterial(params: {
  caCertPath: string;
  caKeyPath: string;
  serverCertPath: string;
  serverKeyPath: string;
}):
  | {
      ok: true;
      caCertPem: string;
      serverCertPem: string;
      serverKeyPem: string;
      spkiSha256Pin: string;
      visualFingerprintHex: string;
      certFingerprintSha256: string;
    }
  | { ok: false; reason: string } {
  const requiredFiles: Array<[string, string]> = [
    ['happy-pharmacy-root-ca.crt', params.caCertPath],
    ['happy-pharmacy-root-ca.key', params.caKeyPath],
    ['server.crt', params.serverCertPath],
    ['server.key', params.serverKeyPath],
  ];

  for (const [label, filePath] of requiredFiles) {
    if (!fs.existsSync(filePath)) {
      return { ok: false, reason: `missing ${label}` };
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return { ok: false, reason: `empty (0-byte) ${label}` };
    }
  }

  let caCertPem: string;
  let caKeyPem: string;
  let serverCertPem: string;
  let serverKeyPem: string;

  try {
    caCertPem = fs.readFileSync(params.caCertPath, 'utf8');
    caKeyPem = fs.readFileSync(params.caKeyPath, 'utf8');
    serverCertPem = fs.readFileSync(params.serverCertPath, 'utf8');
    serverKeyPem = fs.readFileSync(params.serverKeyPath, 'utf8');
  } catch (err) {
    return { ok: false, reason: `unreadable certificate files (${(err as Error).message})` };
  }

  if (!hasValidCertPemBoundaries(caCertPem)) {
    return { ok: false, reason: 'invalid PEM header/footer in happy-pharmacy-root-ca.crt' };
  }
  if (!hasValidPrivateKeyPemBoundaries(caKeyPem)) {
    return { ok: false, reason: 'invalid PEM header/footer in happy-pharmacy-root-ca.key' };
  }
  if (!hasValidCertPemBoundaries(serverCertPem)) {
    return { ok: false, reason: 'invalid PEM header/footer in server.crt' };
  }
  if (!hasValidPrivateKeyPemBoundaries(serverKeyPem)) {
    return { ok: false, reason: 'invalid PEM header/footer in server.key' };
  }

  try {
    const caX509 = new crypto.X509Certificate(caCertPem);
    const serverX509 = new crypto.X509Certificate(serverCertPem);
    const caKeyObj = crypto.createPrivateKey(caKeyPem);
    const serverKeyObj = crypto.createPrivateKey(serverKeyPem);

    if (!caX509.checkPrivateKey(caKeyObj)) {
      return { ok: false, reason: 'root CA certificate does not match private key' };
    }
    if (!serverX509.checkPrivateKey(serverKeyObj)) {
      return { ok: false, reason: 'server certificate does not match server private key' };
    }
    if (!serverX509.verify(caX509.publicKey)) {
      return { ok: false, reason: 'server certificate is not signed by local root CA' };
    }

    const nowMs = Date.now();
    const serverNotBefore = Date.parse(serverX509.validFrom);
    const serverNotAfter = Date.parse(serverX509.validTo);
    const caNotAfter = Date.parse(caX509.validTo);
    const oneDayMs = 24 * 60 * 60 * 1000;

    if (Number.isNaN(serverNotBefore) || Number.isNaN(serverNotAfter) || Number.isNaN(caNotAfter)) {
      return { ok: false, reason: 'unparseable certificate validity dates' };
    }
    if (nowMs < serverNotBefore || nowMs >= serverNotAfter - oneDayMs || nowMs >= caNotAfter - oneDayMs) {
      return { ok: false, reason: 'certificate is expired or expiring within 24 hours' };
    }

    const spkiDer = serverX509.publicKey.export({ type: 'spki', format: 'der' });
    const spkiDigest = crypto.createHash('sha256').update(spkiDer).digest();
    const spkiSha256Pin = `sha256/${spkiDigest.toString('base64')}`;
    const visualFingerprintHex = formatDigestAsVisualHex(spkiDigest);
    const certFingerprintSha256 = serverX509.fingerprint256;

    return {
      ok: true,
      caCertPem,
      serverCertPem,
      serverKeyPem,
      spkiSha256Pin,
      visualFingerprintHex,
      certFingerprintSha256,
    };
  } catch (err) {
    return { ok: false, reason: `malformed X.509 or private key (${(err as Error).message})` };
  }
}

/**
 * Generates (or loads & validates existing) pharmacy-owned Local Private Root CA + Server SAN TLS certificate
 * and calculates the SHA-256 SPKI pin for Android OkHttp PinnedSpkiTrustManager.
 * Automatically repairs missing, zero-byte, truncated, corrupted, mismatched, or expired cert files.
 */
export function ensureLocalTlsCertificates(certsDir: string): LocalTlsMaterial {
  fs.mkdirSync(certsDir, { recursive: true });

  const caCertPath = path.join(certsDir, 'happy-pharmacy-root-ca.crt');
  const caKeyPath = path.join(certsDir, 'happy-pharmacy-root-ca.key');
  const serverCertPath = path.join(certsDir, 'server.crt');
  const serverKeyPath = path.join(certsDir, 'server.key');

  const existing = validateAndParseTlsMaterial({
    caCertPath,
    caKeyPath,
    serverCertPath,
    serverKeyPath,
  });

  if (existing.ok) {
    return {
      caCertPem: existing.caCertPem,
      serverCertPem: existing.serverCertPem,
      serverKeyPem: existing.serverKeyPem,
      spkiSha256Pin: existing.spkiSha256Pin,
      visualFingerprintHex: existing.visualFingerprintHex,
      certFingerprintSha256: existing.certFingerprintSha256,
      regenerated: false,
      regenerationReason: null,
    };
  }

  console.warn(
    `[Happy Pharmacy Khata] Local TLS certificate bundle requires regeneration (${existing.reason}). Generating fresh Root CA and Server SAN certificate...`,
  );

  // Remove any invalid/zero-byte leftovers before atomic regeneration
  for (const filePath of [caCertPath, caKeyPath, serverCertPath, serverKeyPath]) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // continue; atomic write will overwrite
    }
  }

  const caKeys = forge.pki.rsa.generateKeyPair(2048);
  const caCert = forge.pki.createCertificate();
  caCert.publicKey = caKeys.publicKey;
  caCert.serialNumber = crypto.randomBytes(8).toString('hex');
  const now = new Date();
  caCert.validity.notBefore = new Date(now.getTime() - 86400000);
  caCert.validity.notAfter = new Date(now.getTime() + 10 * 365 * 86400000);

  const caAttrs = [
    { name: 'commonName', value: 'Happy Pharmacy Local Root CA' },
    { name: 'organizationName', value: 'Happy Pharmacy Khata' },
    { name: 'countryName', value: 'IN' },
  ];
  caCert.setSubject(caAttrs);
  caCert.setIssuer(caAttrs);
  caCert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  caCert.sign(caKeys.privateKey, forge.md.sha256.create());

  const serverKeys = forge.pki.rsa.generateKeyPair(2048);
  const serverCert = forge.pki.createCertificate();
  serverCert.publicKey = serverKeys.publicKey;
  serverCert.serialNumber = crypto.randomBytes(8).toString('hex');
  serverCert.validity.notBefore = new Date(now.getTime() - 86400000);
  serverCert.validity.notAfter = new Date(now.getTime() + 3 * 365 * 86400000);

  serverCert.setSubject([
    { name: 'commonName', value: 'happy-pharmacy.local' },
    { name: 'organizationName', value: 'Happy Pharmacy Khata' },
  ]);
  serverCert.setIssuer(caAttrs);

  const lanIps = detectLanIpv4Addresses();
  const altNames: Array<{ type: number; value?: string; ip?: string }> = [
    { type: 2, value: 'localhost' },
    { type: 2, value: 'happy-pharmacy.local' },
    { type: 7, ip: '127.0.0.1' },
  ];
  for (const ip of lanIps) {
    if (ip !== '127.0.0.1') {
      altNames.push({ type: 7, ip });
    }
  }

  serverCert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames },
  ]);
  serverCert.sign(caKeys.privateKey, forge.md.sha256.create());

  const caCertPem = forge.pki.certificateToPem(caCert);
  const caKeyPem = forge.pki.privateKeyToPem(caKeys.privateKey);
  const serverCertPem = forge.pki.certificateToPem(serverCert);
  const serverKeyPem = forge.pki.privateKeyToPem(serverKeys.privateKey);

  writeFileAtomic(caCertPath, caCertPem, 0o644);
  writeFileAtomic(caKeyPath, caKeyPem, 0o600);
  writeFileAtomic(serverCertPath, serverCertPem, 0o644);
  writeFileAtomic(serverKeyPath, serverKeyPem, 0o600);

  const verified = validateAndParseTlsMaterial({
    caCertPath,
    caKeyPath,
    serverCertPath,
    serverKeyPath,
  });
  if (!verified.ok) {
    throw new Error(`Failed to verify newly generated local TLS certificates: ${verified.reason}`);
  }

  return {
    caCertPem: verified.caCertPem,
    serverCertPem: verified.serverCertPem,
    serverKeyPem: verified.serverKeyPem,
    spkiSha256Pin: verified.spkiSha256Pin,
    visualFingerprintHex: verified.visualFingerprintHex,
    certFingerprintSha256: verified.certFingerprintSha256,
    regenerated: true,
    regenerationReason: existing.reason,
  };
}

export class SecurityManager {
  private readonly desktopOperatorToken: string;
  private readonly desktopOperatorTokenHash: string;
  public readonly desktopId: string;
  public readonly tlsMaterial: LocalTlsMaterial;

  constructor(
    private readonly db: KhataDatabase,
    private readonly config: ServerConfig,
  ) {
    // Ephemeral in-memory operator session token for the desktop browser (never persisted in localStorage)
    this.desktopOperatorToken = crypto.randomBytes(32).toString('hex');
    this.desktopOperatorTokenHash = hashSecret(this.desktopOperatorToken);
    this.desktopId = db.getOrCreateDesktopId();
    this.tlsMaterial = ensureLocalTlsCertificates(config.certsDir);
  }

  public getDesktopDisplayName(): string {
    const row = this.db.raw
      .prepare('SELECT shop_name FROM business_settings WHERE id = 1')
      .get() as { shop_name?: string } | undefined;
    const shop = row?.shop_name?.trim();
    const host = os.hostname();
    return shop ? `${shop} (${host})` : `Happy Pharmacy Desktop (${host})`;
  }

  public getDesktopBootstrapToken(): string {
    return this.desktopOperatorToken;
  }

  public lanGuardMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.config.enforceLanOnly) {
      next();
      return;
    }
    const remoteIp = req.socket.remoteAddress || req.ip;
    if (!isPrivateOrLoopbackIp(remoteIp)) {
      res.status(403).json({
        error: {
          code: 'LAN_ONLY_ACCESS',
          message: 'Happy Pharmacy Khata only accepts connections from the local shop Wi-Fi network.',
        },
      });
      return;
    }
    next();
  };

  public authenticateMiddleware = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization || '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : queryToken.trim();

    if (!bearer) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Missing device authentication token.',
        },
      });
      return;
    }

    const tokenHash = hashSecret(bearer);

    if (timingSafeEqualsHex(tokenHash, this.desktopOperatorTokenHash)) {
      req.authDeviceId = 'desktop-web';
      req.authIsDesktop = true;
      next();
      return;
    }

    const device = this.db.raw
      .prepare('SELECT id, token_hash, revoked_at FROM paired_devices WHERE revoked_at IS NULL')
      .all() as Array<{ id: string; token_hash: string; revoked_at: string | null }>;

    const matched = device.find((d) => timingSafeEqualsHex(d.token_hash, tokenHash));
    if (!matched) {
      res.status(401).json({
        error: {
          code: 'INVALID_TOKEN',
          message: 'Device token is invalid or has been revoked on the desktop host.',
        },
      });
      return;
    }

    this.db.raw
      .prepare('UPDATE paired_devices SET last_seen_at = ? WHERE id = ?')
      .run(new Date().toISOString(), matched.id);

    req.authDeviceId = matched.id;
    req.authIsDesktop = false;
    next();
  };

  /**
   * Generates a single-use 6-digit pairing code and an Android-compatible PairingQrPayload JSON.
   * Schema matches `com.example.data.remote.PairingQrPayload` (v=1, desktopId, serviceName, urls, code, pin, exp).
   */
  public async createPairingSession(lanIpsOverride?: string[]): Promise<PairingSessionResponse> {
    const code = String(crypto.randomInt(100000, 1000000));
    const secretHash = hashSecret(code);
    const nowMs = Date.now();
    const expMs = nowMs + 3 * 60 * 1000;
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(expMs).toISOString();

    this.db.runImmediate((db) => {
      db.prepare('DELETE FROM pairing_sessions WHERE expires_at < ? OR consumed_at IS NOT NULL').run(nowIso);
      db.prepare(
        `INSERT OR REPLACE INTO pairing_sessions (code, secret_hash, attempts, expires_at, consumed_at, created_at)
         VALUES (?, ?, 0, ?, NULL, ?)`,
      ).run(code, secretHash, expiresAt, nowIso);
    });

    const lanIps = lanIpsOverride ?? detectLanIpv4Addresses();
    const httpsPort = this.config.httpsPort;

    // Android PrivateLanGuard strictly enforces https:// and private RFC-1918 LAN IPs or .local mDNS.
    // Never emit localhost / 127.0.0.1 or cleartext http:// inside the Android QR payload.
    const urls: string[] = lanIps.map((ip) => `https://${ip}:${httpsPort}`);
    urls.push(`https://happy-pharmacy.local:${httpsPort}`);

    let lanWarning: string | null = null;
    if (!this.config.enableLocalHttps) {
      lanWarning =
        'Local HTTPS listener is disabled (ENABLE_LOCAL_HTTPS=false). Enable HTTPS on port ' +
        `${httpsPort} so the Android app can connect with certificate pinning.`;
    } else if (lanIps.length === 0) {
      lanWarning =
        'No private Wi-Fi/Ethernet LAN IPv4 address was detected on this computer. Connect to your pharmacy Wi-Fi (or set HOST_LAN_IP) and regenerate the QR code.';
    }

    const qrPayload: PairingQrPayload = {
      v: 1,
      desktopId: this.desktopId,
      serviceName: 'HappyPharmacyDesktop',
      urls,
      code,
      pin: this.tlsMaterial.spkiSha256Pin,
      exp: expMs,
    };

    const qrDataUrl = await QRCode.toDataURL(JSON.stringify(qrPayload), {
      width: 260,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    });

    return {
      code,
      expires_at: expiresAt,
      qr_data_url: qrDataUrl,
      qr_payload: qrPayload,
      visual_fingerprint: this.tlsMaterial.visualFingerprintHex,
      lan_warning: lanWarning,
    };
  }

  public claimPairingCode(params: {
    code: string;
    deviceName: string;
    androidDeviceId?: string;
    appVersion?: string;
    platform?: string;
  }): {
    // Android PairClaimResponseDto fields
    deviceToken: string;
    tokenIssuedAtMs: number;
    desktopId: string;
    desktopName: string;
    certPinSha256: string;
    nextCertPinSha256: string | null;
    currentCursor: number;
    // Legacy web / test fields preserved for backward compatibility
    device_id: string;
    device_token: string;
    device_name: string;
    spki_sha256_pin: string;
    latest_cursor: number;
  } {
    const cleanCode = String(params.code || '').trim();
    const deviceName = String(params.deviceName || 'Android Phone').trim().slice(0, 80);
    if (!/^\d{6}$/.test(cleanCode)) {
      throw Object.assign(new Error('Pairing code must be a 6-digit number.'), {
        status: 400,
        code: 'VALIDATION_ERROR',
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const rawToken = `hpk_${crypto.randomBytes(32).toString('hex')}`;
    const tokenHash = hashSecret(rawToken);
    const tokenPrefix = rawToken.slice(0, 12);
    const requestedDeviceId = String(params.androidDeviceId || '').trim().slice(0, 128);
    const deviceId = requestedDeviceId || crypto.randomUUID();
    const platformLabel = params.appVersion
      ? `${params.platform || 'android'} (${String(params.appVersion).trim().slice(0, 24)})`
      : params.platform || 'android';

    const latestCursor = this.db.runImmediate((db) => {
      const session = db
        .prepare('SELECT code, secret_hash, attempts, expires_at, consumed_at FROM pairing_sessions WHERE code = ?')
        .get(cleanCode) as
        | { code: string; secret_hash: string; attempts: number; expires_at: string; consumed_at: string | null }
        | undefined;

      if (!session) {
        throw Object.assign(new Error('Pairing code is invalid. Generate a fresh code on desktop.'), {
          status: 401,
          code: 'VALIDATION_ERROR',
        });
      }
      if (session.consumed_at) {
        throw Object.assign(new Error('This pairing code was already used. Generate a fresh code on desktop.'), {
          status: 409,
          code: 'PAIRING_CODE_USED',
        });
      }
      if (session.attempts >= 5) {
        throw Object.assign(new Error('Too many failed attempts. Generate a new pairing code on desktop.'), {
          status: 429,
          code: 'RATE_LIMITED',
        });
      }
      if (session.expires_at < nowIso) {
        throw Object.assign(new Error('This pairing code has expired. Generate a new code on desktop.'), {
          status: 410,
          code: 'PAIRING_CODE_EXPIRED',
        });
      }
      if (!timingSafeEqualsHex(session.secret_hash, hashSecret(cleanCode))) {
        db.prepare('UPDATE pairing_sessions SET attempts = attempts + 1 WHERE code = ?').run(cleanCode);
        throw Object.assign(new Error('Invalid pairing code.'), { status: 401, code: 'VALIDATION_ERROR' });
      }

      db.prepare('UPDATE pairing_sessions SET consumed_at = ? WHERE code = ?').run(nowIso, cleanCode);
      db.prepare(
        `INSERT OR REPLACE INTO paired_devices (id, device_name, platform, token_hash, token_prefix, paired_at, last_seen_at, last_cursor, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
      ).run(deviceId, deviceName, platformLabel, tokenHash, tokenPrefix, nowIso, nowIso);

      return this.db.getLatestCursor();
    });

    const desktopName = this.getDesktopDisplayName();

    return {
      deviceToken: rawToken,
      tokenIssuedAtMs: nowMs,
      desktopId: this.desktopId,
      desktopName,
      certPinSha256: this.tlsMaterial.spkiSha256Pin,
      nextCertPinSha256: null,
      currentCursor: latestCursor,
      device_id: deviceId,
      device_token: rawToken,
      device_name: deviceName,
      spki_sha256_pin: this.tlsMaterial.spkiSha256Pin,
      latest_cursor: latestCursor,
    };
  }

  public rotateDeviceToken(deviceId: string): { deviceToken: string; tokenIssuedAtMs: number } {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const rawToken = `hpk_${crypto.randomBytes(32).toString('hex')}`;
    const tokenHash = hashSecret(rawToken);
    const tokenPrefix = rawToken.slice(0, 12);

    const info = this.db.raw
      .prepare(
        `UPDATE paired_devices
         SET token_hash = ?, token_prefix = ?, last_seen_at = ?
         WHERE id = ? AND revoked_at IS NULL`,
      )
      .run(tokenHash, tokenPrefix, nowIso, deviceId);

    if (info.changes === 0) {
      throw Object.assign(new Error('Active paired device not found.'), {
        status: 404,
        code: 'DEVICE_NOT_FOUND',
      });
    }

    return { deviceToken: rawToken, tokenIssuedAtMs: nowMs };
  }
}

export function hashRequestPayload(body: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
}

/**
 * Wraps a mutating database operation with atomic idempotency key lookup & replay.
 */
export function executeWithIdempotency<T>(
  db: KhataDatabase,
  params: {
    idempotencyKey?: string;
    method: string;
    path: string;
    requestBody: unknown;
  },
  operation: () => { status: number; body: T },
): { status: number; body: T; replayed: boolean } {
  const key = params.idempotencyKey?.trim();
  if (!key) {
    const res = operation();
    return { ...res, replayed: false };
  }

  const reqHash = hashRequestPayload(params.requestBody);

  return db.runImmediate((conn) => {
    const existing = conn
      .prepare('SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE key = ?')
      .get(key) as { request_hash: string; response_status: number; response_body: string } | undefined;

    if (existing) {
      if (existing.request_hash !== reqHash) {
        throw Object.assign(
          new Error('Idempotency-Key was already used with a different request payload.'),
          { status: 409, code: 'IDEMPOTENCY_CONFLICT' },
        );
      }
      return {
        status: existing.response_status,
        body: JSON.parse(existing.response_body) as T,
        replayed: true,
      };
    }

    const result = operation();
    conn
      .prepare(
        `INSERT INTO idempotency_keys (key, method, path, request_hash, response_status, response_body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(key, params.method, params.path, reqHash, result.status, JSON.stringify(result.body), new Date().toISOString());

    return { ...result, replayed: false };
  });
}
