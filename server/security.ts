import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import forge from 'node-forge';
import QRCode from 'qrcode';
import type { ServerConfig } from './config';
import { detectLanIpv4Addresses, isPrivateOrLoopbackIp } from './config';
import type { KhataDatabase } from './db';
import type { PairingSessionResponse } from '../src/shared/types';

export interface LocalTlsMaterial {
  caCertPem: string;
  serverCertPem: string;
  serverKeyPem: string;
  spkiSha256Pin: string;
  certFingerprintSha256: string;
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
 * Generates (or loads existing) pharmacy-owned Local Private Root CA + Server SAN TLS certificate
 * and calculates the SHA-256 SPKI pin for Android OkHttp CertificatePinner.
 */
export function ensureLocalTlsCertificates(certsDir: string): LocalTlsMaterial {
  const caCertPath = path.join(certsDir, 'happy-pharmacy-root-ca.crt');
  const caKeyPath = path.join(certsDir, 'happy-pharmacy-root-ca.key');
  const serverCertPath = path.join(certsDir, 'server.crt');
  const serverKeyPath = path.join(certsDir, 'server.key');

  let caCertPem: string;
  let serverCertPem: string;
  let serverKeyPem: string;

  if (
    fs.existsSync(caCertPath) &&
    fs.existsSync(serverCertPath) &&
    fs.existsSync(serverKeyPath)
  ) {
    caCertPem = fs.readFileSync(caCertPath, 'utf8');
    serverCertPem = fs.readFileSync(serverCertPath, 'utf8');
    serverKeyPem = fs.readFileSync(serverKeyPath, 'utf8');
  } else {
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

    caCertPem = forge.pki.certificateToPem(caCert);
    const caKeyPem = forge.pki.privateKeyToPem(caKeys.privateKey);
    serverCertPem = forge.pki.certificateToPem(serverCert);
    serverKeyPem = forge.pki.privateKeyToPem(serverKeys.privateKey);

    fs.writeFileSync(caCertPath, caCertPem, { mode: 0o644 });
    fs.writeFileSync(caKeyPath, caKeyPem, { mode: 0o600 });
    fs.writeFileSync(serverCertPath, serverCertPem, { mode: 0o644 });
    fs.writeFileSync(serverKeyPath, serverKeyPem, { mode: 0o600 });
  }

  // Compute standard SPKI SHA-256 base64 pin (matching Android OkHttp CertificatePinner `sha256/...`)
  const x509 = new crypto.X509Certificate(serverCertPem);
  const spkiDer = x509.publicKey.export({ type: 'spki', format: 'der' });
  const spkiSha256Pin = `sha256/${crypto.createHash('sha256').update(spkiDer).digest('base64')}`;
  const certFingerprintSha256 = x509.fingerprint256;

  return {
    caCertPem,
    serverCertPem,
    serverKeyPem,
    spkiSha256Pin,
    certFingerprintSha256,
  };
}

export class SecurityManager {
  private readonly desktopOperatorToken: string;
  private readonly desktopOperatorTokenHash: string;
  public readonly tlsMaterial: LocalTlsMaterial;

  constructor(
    private readonly db: KhataDatabase,
    private readonly config: ServerConfig,
  ) {
    // Ephemeral in-memory operator session token for the desktop browser (never persisted in localStorage)
    this.desktopOperatorToken = crypto.randomBytes(32).toString('hex');
    this.desktopOperatorTokenHash = hashSecret(this.desktopOperatorToken);
    this.tlsMaterial = ensureLocalTlsCertificates(config.certsDir);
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

  public async createPairingSession(): Promise<PairingSessionResponse> {
    const code = String(crypto.randomInt(100000, 999999));
    const secretHash = hashSecret(code);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 3 * 60 * 1000).toISOString();

    this.db.runImmediate((db) => {
      db.prepare('DELETE FROM pairing_sessions WHERE expires_at < ? OR consumed_at IS NOT NULL').run(
        now.toISOString(),
      );
      db.prepare(
        `INSERT OR REPLACE INTO pairing_sessions (code, secret_hash, attempts, expires_at, consumed_at, created_at)
         VALUES (?, ?, 0, ?, NULL, ?)`,
      ).run(code, secretHash, expiresAt, now.toISOString());
    });

    const lanIps = detectLanIpv4Addresses();
    const primaryHost = lanIps[0] || '127.0.0.1';
    const protocol: 'https' | 'http' = this.config.enableLocalHttps ? 'https' : 'http';
    const port = this.config.enableLocalHttps ? this.config.httpsPort : this.config.port;

    const qrPayload = {
      host: primaryHost,
      mdns: 'happy-pharmacy.local',
      port,
      protocol,
      code,
      spki_sha256_pin: this.tlsMaterial.spkiSha256Pin,
      expires_at: expiresAt,
    };

    const qrDataUrl = await QRCode.toDataURL(JSON.stringify(qrPayload), {
      width: 240,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    });

    return {
      code,
      expires_at: expiresAt,
      qr_data_url: qrDataUrl,
      qr_payload: qrPayload,
    };
  }

  public claimPairingCode(params: {
    code: string;
    deviceName: string;
    platform?: string;
  }): {
    device_id: string;
    device_token: string;
    device_name: string;
    spki_sha256_pin: string;
    latest_cursor: number;
  } {
    const cleanCode = String(params.code || '').trim();
    const deviceName = String(params.deviceName || 'Android Phone').trim().slice(0, 80);
    if (!/^\d{6}$/.test(cleanCode)) {
      throw Object.assign(new Error('Pairing code must be a 6-digit number'), { status: 400, code: 'INVALID_CODE' });
    }

    const nowIso = new Date().toISOString();
    const rawToken = `hpk_${crypto.randomBytes(32).toString('hex')}`;
    const tokenHash = hashSecret(rawToken);
    const tokenPrefix = rawToken.slice(0, 12);
    const deviceId = crypto.randomUUID();

    const latestCursor = this.db.runImmediate((db) => {
      const session = db
        .prepare('SELECT code, secret_hash, attempts, expires_at, consumed_at FROM pairing_sessions WHERE code = ?')
        .get(cleanCode) as
        | { code: string; secret_hash: string; attempts: number; expires_at: string; consumed_at: string | null }
        | undefined;

      if (!session || session.consumed_at) {
        throw Object.assign(new Error('Pairing code is invalid or has already been used.'), {
          status: 401,
          code: 'PAIRING_INVALID',
        });
      }
      if (session.attempts >= 5) {
        throw Object.assign(new Error('Too many failed attempts. Generate a new pairing code on desktop.'), {
          status: 429,
          code: 'PAIRING_LOCKED',
        });
      }
      if (session.expires_at < nowIso) {
        throw Object.assign(new Error('Pairing code expired. Generate a fresh QR code on desktop.'), {
          status: 401,
          code: 'PAIRING_EXPIRED',
        });
      }
      if (!timingSafeEqualsHex(session.secret_hash, hashSecret(cleanCode))) {
        db.prepare('UPDATE pairing_sessions SET attempts = attempts + 1 WHERE code = ?').run(cleanCode);
        throw Object.assign(new Error('Invalid pairing code.'), { status: 401, code: 'PAIRING_INVALID' });
      }

      db.prepare('UPDATE pairing_sessions SET consumed_at = ? WHERE code = ?').run(nowIso, cleanCode);
      db.prepare(
        `INSERT INTO paired_devices (id, device_name, platform, token_hash, token_prefix, paired_at, last_seen_at, last_cursor, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
      ).run(deviceId, deviceName, params.platform || 'android', tokenHash, tokenPrefix, nowIso, nowIso);

      return this.db.getLatestCursor();
    });

    return {
      device_id: deviceId,
      device_token: rawToken,
      device_name: deviceName,
      spki_sha256_pin: this.tlsMaterial.spkiSha256Pin,
      latest_cursor: latestCursor,
    };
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
