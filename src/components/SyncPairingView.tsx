import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from 'lucide-react';
import { api, downloadProtectedFile, type ConnectionState } from '../lib/api';
import type { ChangeLogEvent, NetworkInfo, PairedDevice, PairingSessionResponse } from '../shared/types';

interface SyncPairingViewProps {
  connectionState: ConnectionState;
  refreshSignal: number;
  onDataMutated: (msg: string) => void;
}

export function SyncPairingView({
  connectionState,
  refreshSignal,
  onDataMutated,
}: SyncPairingViewProps) {
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [changes, setChanges] = useState<ChangeLogEvent[]>([]);
  const [pairing, setPairing] = useState<PairingSessionResponse | null>(null);
  const [creatingPair, setCreatingPair] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const [netRes, devRes, chgRes] = await Promise.all([
        api.getNetworkInfo(),
        api.listDevices(),
        api.getSyncChanges(0),
      ]);
      setNetwork(netRes);
      setDevices(devRes.devices);
      setChanges(chgRes.changes.slice(-15).reverse());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshSignal]);

  const handleGeneratePairing = async () => {
    setCreatingPair(true);
    setError('');
    try {
      const session = await api.createPairingSession();
      setPairing(session);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreatingPair(false);
    }
  };

  const handleRevoke = async (dev: PairedDevice) => {
    try {
      await api.revokeDevice(dev.id);
      await loadAll();
      onDataMutated(`Revoked access for "${dev.device_name}".`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const copyValue = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      // ignore
    }
  };

  const detectedLanIps = network?.lan_ips || [];
  const httpsPort = network?.https_port || 8443;
  const primaryLanUrl =
    detectedLanIps.length > 0 ? `https://${detectedLanIps[0]}:${httpsPort}` : `https://happy-pharmacy.local:${httpsPort}`;

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {network && !network.https_enabled && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          Local HTTPS is currently disabled. Start the server with{' '}
          <code className="font-mono-tabular font-semibold">ENABLE_LOCAL_HTTPS=true</code> so the Android app can
          connect over pinned HTTPS on port {httpsPort}.
        </div>
      )}

      {network && network.https_enabled && detectedLanIps.length === 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          No private Wi-Fi/Ethernet LAN IPv4 address was detected on this machine. Connect this PC to your pharmacy
          Wi-Fi network (or set <code className="font-mono-tabular font-semibold">HOST_LAN_IP</code>) before scanning
          the QR code from Android.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: QR Device Pairing */}
        <section className="lg:col-span-5 rounded-lg border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Pair Android Phone</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Generates a 3-minute single-use v1 pairing QR with local HTTPS LAN endpoints &amp; SPKI pin
              </p>
            </div>
            <QrCode className="h-5 w-5 text-teal-700 shrink-0" />
          </div>

          {pairing ? (
            <div className="space-y-4">
              {pairing.lan_warning && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                  {pairing.lan_warning}
                </div>
              )}
              <div className="flex flex-col items-center rounded-md border border-slate-200 bg-slate-50 p-5">
                <img
                  src={pairing.qr_data_url}
                  alt="Android Wi-Fi Pairing QR Code"
                  className="qr-paper h-52 w-52 rounded border border-slate-200 bg-white p-1"
                />
                <p className="mt-3 text-xs text-slate-500">Manual 6-Digit Pairing Code</p>
                <p className="mt-0.5 font-mono-tabular text-2xl font-bold tracking-widest text-slate-900">
                  {pairing.code}
                </p>
                <p className="mt-1 font-mono-tabular text-[11px] text-slate-500">
                  Protocol v{pairing.qr_payload.v} · Expires at {new Date(pairing.expires_at).toLocaleTimeString()}
                </p>
                <p className="mt-1.5 text-center font-mono-tabular text-[11px] text-slate-600 break-all">
                  {pairing.qr_payload.urls[0]}
                </p>
              </div>
              <button
                type="button"
                onClick={handleGeneratePairing}
                disabled={creatingPair}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Generate Fresh Code
              </button>
            </div>
          ) : (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-6 text-center space-y-3">
              <p className="text-xs leading-relaxed text-slate-600">
                Open <strong>Happy Pharmacy Khata</strong> on your Android phone (on the same shop Wi-Fi) and scan
                the QR code to pair securely with persistent device credentials.
              </p>
              <button
                type="button"
                onClick={handleGeneratePairing}
                disabled={creatingPair}
                className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                <QrCode className="h-3.5 w-3.5" />
                {creatingPair ? 'Generating...' : 'Generate Pairing QR Code'}
              </button>
            </div>
          )}

          {/* Local HTTPS & SPKI Pin Details */}
          {network && (
            <div className="space-y-3 border-t border-slate-200 pt-4 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700">Android HTTPS LAN URL</span>
                <button
                  type="button"
                  onClick={() => copyValue('url', primaryLanUrl)}
                  className="inline-flex items-center gap-1 font-mono-tabular text-teal-700 hover:text-teal-800"
                >
                  {primaryLanUrl}
                  {copiedKey === 'url' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700">mDNS Hostname</span>
                <span className="font-mono-tabular text-slate-900">{network.mdns_host}</span>
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-700">Visual Certificate Fingerprint</span>
                  <button
                    type="button"
                    onClick={() => copyValue('vfp', network.visual_fingerprint)}
                    className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-800"
                  >
                    {copiedKey === 'vfp' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="mt-1 break-all rounded bg-slate-50 px-2.5 py-1.5 font-mono-tabular text-[11px] font-semibold tracking-wide text-slate-800 border border-slate-200">
                  {network.visual_fingerprint}
                </p>
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-700">Android SPKI SHA-256 Pin</span>
                  <button
                    type="button"
                    onClick={() => copyValue('pin', network.spki_sha256_pin)}
                    className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-800"
                  >
                    {copiedKey === 'pin' ? 'Copied' : 'Copy Pin'}
                  </button>
                </div>
                <p className="mt-1 break-all rounded bg-slate-50 px-2.5 py-1.5 font-mono-tabular text-[11px] text-slate-700 border border-slate-200">
                  {network.spki_sha256_pin}
                </p>
              </div>
              <button
                type="button"
                onClick={() => downloadProtectedFile('/system/ca-cert', 'happy-pharmacy-root-ca.crt')}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                Download Local Root CA (.crt)
              </button>
            </div>
          )}
        </section>

        {/* Right: Paired Devices, Live Sync Stream & Windows Setup */}
        <div className="lg:col-span-7 space-y-6">
          <section className="rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-teal-700" />
                <h2 className="text-sm font-semibold text-slate-900">Paired Android Devices</h2>
              </div>
              <span className="text-xs text-slate-500">
                SSE Stream:{' '}
                <strong
                  className={
                    connectionState === 'connected'
                      ? 'text-emerald-700'
                      : connectionState === 'reconnecting'
                        ? 'text-amber-700'
                        : 'text-red-700'
                  }
                >
                  {connectionState === 'connected'
                    ? 'Connected'
                    : connectionState === 'reconnecting'
                      ? 'Reconnecting'
                      : 'Disconnected'}
                </strong>{' '}
                · Cursor #{network?.latest_cursor ?? 0}
              </span>
            </div>

            {devices.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No Android devices paired yet. Generate a QR code on the left to authorize your pharmacy phone.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {devices.map((dev) => (
                  <div key={dev.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                    <div>
                      <p className="font-medium text-slate-900">
                        {dev.device_name}{' '}
                        <span className="font-normal text-slate-500">· {dev.platform}</span>
                      </p>
                      <p className="mt-0.5 font-mono-tabular text-[11px] text-slate-500">
                        Token {dev.token_prefix}… · Synced cursor #{dev.last_cursor} · Last seen{' '}
                        {dev.last_seen_at ? new Date(dev.last_seen_at).toLocaleString() : 'Never'}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {dev.revoked_at ? (
                        <span className="font-medium text-red-700">Revoked</span>
                      ) : (
                        <>
                          <span className={dev.is_online ? 'font-medium text-emerald-700' : 'text-slate-500'}>
                            {dev.is_online ? 'Online' : 'Standby'}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRevoke(dev)}
                            className="inline-flex items-center gap-1 rounded border border-red-200 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            Revoke
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-lg border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">Recent Synchronization Change Log</h2>
              <p className="text-xs text-slate-500">Ordered cursor stream consumed by Android for deterministic catch-up</p>
            </div>
            <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 text-xs">
              {changes.length === 0 ? (
                <p className="p-5 text-slate-500">No sync events recorded yet.</p>
              ) : (
                changes.map((c) => (
                  <div key={c.cursor} className="flex items-center justify-between gap-3 px-5 py-2.5">
                    <div>
                      <span className="font-mono-tabular font-semibold text-slate-900">#{c.cursor}</span>
                      <span className="mx-1.5 text-slate-300">·</span>
                      <span className="font-medium text-slate-800">{c.entity_type}</span>
                      <span className="mx-1.5 text-slate-300">·</span>
                      <span className="text-slate-600">{c.operation}</span>
                      <span className="mx-1.5 text-slate-300">·</span>
                      <span className="text-slate-500">{c.source_device_id}</span>
                    </div>
                    <span className="font-mono-tabular text-[11px] text-slate-400 shrink-0">
                      {new Date(c.created_at).toLocaleTimeString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-xs text-slate-600">
            <div className="flex items-center gap-2 text-slate-900">
              <ShieldCheck className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-semibold">Windows Host, Firewall &amp; Local Wi-Fi Setup</h2>
            </div>
            <ul className="list-disc pl-5 space-y-1.5 leading-relaxed">
              <li>
                <strong>Always-On Windows Service:</strong> Run the included Windows service installer script once as
                Administrator. The local server stays running even when Chrome is closed and auto-starts after Windows
                restarts.
              </li>
              <li>
                <strong>Private Wi-Fi Only:</strong> Ensure your shop Wi-Fi network profile in Windows Settings is set
                to <strong>Private</strong>. The firewall rule opens TCP port <code className="font-mono-tabular">8443</code>{' '}
                only on Private networks—never on Public networks or the internet.
              </li>
              <li>
                <strong>Stable IP Address:</strong> Reserve a static LAN IP for this desktop PC in your shop Wi-Fi
                router&apos;s DHCP table (e.g. <code className="font-mono-tabular">192.168.1.50</code>) so Android reconnects
                immediately after router power cuts.
              </li>
              <li>
                <strong>Android Offline Queue:</strong> If the phone temporarily loses shop Wi-Fi, new entries queue
                locally and invoices receive a provisional draft tag until the server assigns the official sequential
                GST invoice number on reconnect.
              </li>
            </ul>
            <div className="flex items-center gap-2 pt-1 text-[11px] text-slate-500">
              <Wifi className="h-3.5 w-3.5 text-teal-700" />
              <span>Local SQLite Storage Path: <code className="font-mono-tabular">{network?.data_dir || './data'}</code></span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
