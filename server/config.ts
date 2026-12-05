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
    enableLocalHttps: process.env.ENABLE_LOCAL_HTTPS !== 'false',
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

export function isPrivateLanIpv4(ip: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  const parts = ip.split('.').map(Number);
  if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  // Strictly RFC-1918 private IPv4 ranges (excludes loopback 127.*, APIPA 169.254.*, and public IPs)
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

interface CandidateInterface {
  name: string;
  address: string;
  score: number;
}

const VIRTUAL_ADAPTER_PATTERN =
  /vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|br-|veth|tailscale|zerotier|hamachi|bluetooth|loopback|nordlynx|wireguard|wg\d|utun|tun\d|tap\d|npcap/i;
const PHYSICAL_WIFI_PATTERN = /wi-?fi|wireless|wlan|wlp/i;
const PHYSICAL_ETHERNET_PATTERN = /ethernet|eth\d|en\d|enp/i;

export function scoreLanInterface(ifaceName: string, address: string): number {
  let score = 0;
  // Prefer typical home/shop Wi-Fi subnets first
  if (address.startsWith('192.168.')) {
    score += 40;
  } else if (address.startsWith('10.')) {
    score += 30;
  } else {
    score += 15;
  }

  // Common VirtualBox host-only subnet
  if (address.startsWith('192.168.56.')) {
    score -= 60;
  }

  if (VIRTUAL_ADAPTER_PATTERN.test(ifaceName)) {
    score -= 100;
  } else if (PHYSICAL_WIFI_PATTERN.test(ifaceName)) {
    score += 50;
  } else if (PHYSICAL_ETHERNET_PATTERN.test(ifaceName)) {
    score += 35;
  }

  return score;
}

/**
 * Returns reachable RFC-1918 private LAN IPv4 addresses sorted with real Wi-Fi/Ethernet adapters first.
 * Never returns loopback (127.0.0.1) or APIPA (169.254.x.x).
 * Honors optional HOST_LAN_IP env override when explicitly set to a valid private LAN IPv4.
 */
export function detectLanIpv4Addresses(
  interfacesOverride?: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
  hostLanIpOverride?: string,
): string[] {
  const overrideIp = (hostLanIpOverride ?? process.env.HOST_LAN_IP ?? '').trim();
  const candidates: CandidateInterface[] = [];
  const seen = new Set<string>();

  if (overrideIp && isPrivateLanIpv4(overrideIp)) {
    candidates.push({ name: 'HOST_LAN_IP', address: overrideIp, score: 1000 });
    seen.add(overrideIp);
  }

  const interfaces = interfacesOverride ?? os.networkInterfaces();
  for (const [ifaceName, ifaceList] of Object.entries(interfaces)) {
    if (!ifaceList) continue;
    for (const addr of ifaceList) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (!isPrivateLanIpv4(addr.address)) continue;
      if (seen.has(addr.address)) continue;
      seen.add(addr.address);
      candidates.push({
        name: ifaceName,
        address: addr.address,
        score: scoreLanInterface(ifaceName, addr.address),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));
  return candidates.map((c) => c.address);
}

export function isPrivateOrLoopbackIp(rawIp: string | undefined): boolean {
  if (!rawIp) return false;
  const ip = rawIp.replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  return isPrivateLanIpv4(ip);
}

export function isLoopbackIp(rawIp: string | undefined): boolean {
  if (!rawIp) return false;
  const ip = rawIp.replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}
