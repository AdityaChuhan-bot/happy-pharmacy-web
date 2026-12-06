import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { detectLanIpv4Addresses, loadServerConfig } from './server/config';
import { KhataDatabase } from './server/db';
import { SyncEventBus } from './server/events';
import { createApiRouter } from './server/routes';
import { SecurityManager } from './server/security';
import { BackupService } from './server/services/backupService';
import { LedgerService } from './server/services/ledgerService';
import { MigrationService } from './server/services/migrationService';

export function buildKhataApp(overrideDataDir?: string, options?: { seedIfEmpty?: boolean }) {
  const config = loadServerConfig(overrideDataDir);
  const db = new KhataDatabase(config.dbPath, options);
  const events = new SyncEventBus();
  const security = new SecurityManager(db, config);
  const ledger = new LedgerService(db, events);
  const backups = new BackupService(db, config, ledger, events);
  const migration = new MigrationService(db, config, backups, events);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));

  app.use(
    '/api/v1',
    createApiRouter({
      config,
      db,
      events,
      security,
      ledger,
      backups,
      migration,
    }),
  );

  return { app, config, db, events, security, ledger, backups, migration };
}

async function startServer() {
  const { app, config, db, events, security, backups } = buildKhataApp();
  backups.startDailyAutoBackupScheduler();

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd && !fs.existsSync(path.join(distDir, 'index.html'))) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (isProd || fs.existsSync(path.join(distDir, 'index.html'))) {
    if (!isProd) {
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const httpServer = http.createServer(app);
  httpServer.listen(config.port, '0.0.0.0', () => {
    const localUrl = `http://127.0.0.1:${config.port}`;
    console.log(`[Happy Pharmacy Khata] Desktop Web UI listening on ${localUrl}`);
    console.log(`[Happy Pharmacy Khata] SQLite database stored at ${config.dbPath}`);
    console.log(`[Happy Pharmacy Khata] Desktop ID: ${security.desktopId}`);
    console.log(`[Happy Pharmacy Khata] TLS SPKI Pin: ${security.tlsMaterial.spkiSha256Pin}`);
    console.log(`[Happy Pharmacy Khata] Visual Fingerprint: ${security.tlsMaterial.visualFingerprintHex}`);

    if (process.env.OPEN_BROWSER_ON_READY === 'true' && process.platform === 'win32') {
      try {
        const child = spawn('cmd', ['/c', 'start', '', localUrl], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
      } catch {
        // Non-fatal: operator can still open localUrl manually
      }
    }
  });

  let httpsServer: https.Server | null = null;
  if (config.enableLocalHttps) {
    httpsServer = https.createServer(
      {
        cert: `${security.tlsMaterial.serverCertPem}\n${security.tlsMaterial.caCertPem}`,
        key: security.tlsMaterial.serverKeyPem,
      },
      app,
    );
    security.setTlsUpdateListener((updatedTls) => {
      try {
        httpsServer?.setSecureContext({
          cert: `${updatedTls.serverCertPem}\n${updatedTls.caCertPem}`,
          key: updatedTls.serverKeyPem,
        });
        console.log(
          `[Happy Pharmacy Khata] Live HTTPS listener reloaded with updated SAN certificate (IPs: ${updatedTls.sanIps.join(', ')}) · SPKI Pin: ${updatedTls.spkiSha256Pin}`,
        );
      } catch (err) {
        console.error('[Happy Pharmacy Khata] Failed to reload HTTPS TLS context:', err);
      }
    });
    httpsServer.on('error', (err: NodeJS.ErrnoException) => {
      console.error(
        `[Happy Pharmacy Khata] Local HTTPS listener error on port ${config.httpsPort}: ${err.message}`,
      );
    });
    httpsServer.listen(config.httpsPort, '0.0.0.0', () => {
      const lanIps = detectLanIpv4Addresses();
      console.log(
        `[Happy Pharmacy Khata] Local HTTPS LAN server listening on https://0.0.0.0:${config.httpsPort} (SAN IPs: ${security.tlsMaterial.sanIps.join(', ')})`,
      );
      if (lanIps.length > 0) {
        console.log(
          `[Happy Pharmacy Khata] Android Wi-Fi HTTPS endpoint(s): ${lanIps
            .map((ip) => `https://${ip}:${config.httpsPort}`)
            .join(', ')}`,
        );
      } else {
        console.warn(
          '[Happy Pharmacy Khata] No private Wi-Fi/Ethernet LAN IPv4 detected. Connect to local Wi-Fi before generating a pairing QR code.',
        );
      }
    });
  }

  const shutdown = () => {
    backups.stopScheduler();
    events.destroy();
    httpServer.close();
    httpsServer?.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Only auto-start when run directly (allows tests to import buildKhataApp cleanly)
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('[Happy Pharmacy Khata] Fatal startup error:', err);
    process.exit(1);
  });
}
