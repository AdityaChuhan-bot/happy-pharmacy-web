import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ServerConfig {
  port: number;
  httpsPort: number;
  enableLocalHttps: boolean;
  enforceLanOnly: boolean;
  dataDir: string;
  dbPath: string;
  backupsDir: string;
  certsDir: string;
  tmpDir: string;
  autoBackupHour: number;
  autoBackupPassphrase: string;
}

export function loadServerConfig(overrideDataDir?: string): ServerConfig {
  const defaultBase =
    process.platform === 'win32' && process.env.NODE_ENV === 'production'
      ? path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'HappyPharmacyKhata')
      : path.resolve(process.cwd(), 'data');

  const dataDir = path.resolve(overrideDataDir || process.env.DATA_DIR || defaultBase);
  const dbDir = path.join(dataDir, 'db');
  const backupsDir = path.join(dataDir, 'backups');
  const certsDir = path.join(dataDir, 'certs');
  const tmpDir = path.join(dataDir, 'tmp');

  for (const dir of [dataDir, dbDir, backupsDir, certsDir, tmpDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    port: Number(process.env.PORT || 3000),
    httpsPort: Number(process.env.HTTPS_PORT || 8443),
    enableLocalHttps: process.env.ENABLE_LOCAL_HTTPS === 'true',
    enforceLanOnly: process.env.ENFORCE_LAN_ONLY === 'true',
    dataDir,
    dbPath: path.join(dbDir, 'khata.sqlite'),
    backupsDir,
    certsDir,
    tmpDir,
    autoBackupHour: Number(process.env.AUTO_BACKUP_HOUR || 22),
    autoBackupPassphrase: process.env.AUTO_BACKUP_PASSPHRASE || '',
  };
}

/**
 * Normalizes a candidate filename/subpath and guarantees it stays strictly inside baseDir.
 */
export function resolveSafePath(baseDir: string, unsafeFilename: string): string {
  const normalizedBase = path.resolve(baseDir);
  const cleanName = path.basename(unsafeFilename);
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    throw new Error('Invalid file path');
  }
  const resolved = path.resolve(normalizedBase, cleanName);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Path escapes allowed directory');
  }
  return resolved;
}

export function detectLanIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const ifaceList of Object.values(interfaces)) {
    if (!ifaceList) continue;
    for (const addr of ifaceList) {
      if (addr.family === 'IPv4' && !addr.internal) {
        ips.push(addr.address);
      }
    }
  }
  return ips.length > 0 ? ips : ['127.0.0.1'];
}

export function isPrivateOrLoopbackIp(rawIp: string | undefined): boolean {
  if (!rawIp) return false;
  const ip = rawIp.replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('10.')) return true;
  if (ip.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  return false;
}

export function isLoopbackIp(rawIp: string | undefined): boolean {
  if (!rawIp) return false;
  const ip = rawIp.replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}
