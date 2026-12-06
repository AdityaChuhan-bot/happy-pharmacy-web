import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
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
import type { ChangeLogEvent, NetworkInfo, PairedDevice, PairingSessionResponse, SyncErrorRecord } from '../shared/types';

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
  const [syncErrors, setSyncErrors] = useState<SyncErrorRecord[]>([]);
  const [pairing, setPairing] = useState<PairingSessionResponse | null>(null);
  const [creatingPair, setCreatingPair] = useState(false);
  const [checkingNetwork, setCheckingNetwork] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setError('');
    setCheckingNetwork(true);
    try {
      const [netRes, devRes, chgRes, errRes] = await Promise.all([
        api.getNetworkInfo(),
        api.listDevices(),
        api.getSyncChanges(0),
        api.getSyncErrors(),
      ]);
      setNetwork(netRes);
      setDevices(devRes.devices);
      setChanges(chgRes.changes.slice(-15).reverse());
      setSyncErrors(errRes.errors || []);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCheckingNetwork(false);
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
      // Refresh network diagnostics in case the server certificate SANs were regenerated for a new LAN IP
      const latestNet = await api.getNetworkInfo();
      setNetwork(latestNet);
    } catch (err) {
      setPairing(null);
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

  const httpsPort = network?.https_port || 8443;
  const hasUsableLanIp = Boolean(network?.has_usable_lan_ip && network.primary_lan_ip);
  const httpsEnabled = Boolean(network?.https_enabled);
  const canGenerateQr = Boolean(network && httpsEnabled && hasUsableLanIp);
  const pairingUrl = network?.pairing_url || null;
  const lanInterfaces = network?.lan_interfaces || [];
  const certSanIps = (network?.cert_san_ips || []).filter((ip) => ip !== '127.0.0.1');

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {network && !httpsEnabled && (
        <div className="flex items-start gap-2.5 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <p className="font-semibold">Local HTTPS is disabled — Android pairing is blocked</p>
            <p className="mt-0.5">
              Start the server with{' '}
              <code className="font-mono-tabular font-semibold">ENABLE_LOCAL_HTTPS=true</code> so the Android app can
              connect over pinned HTTPS on port {httpsPort}.
            </p>
          </div>
        </div>
      )}

      {network && httpsEnabled && !hasUsableLanIp && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div className="min-w-0">
              <p className="font-semibold">No reachable Wi-Fi or Ethernet LAN IPv4 address detected</p>
              <p className="mt-0.5 leading-relaxed">
                Pairing QR generation is paused so Android never receives an unresolvable address. Connect this laptop
                to your shop Wi-Fi network (or set <code className="font-mono-tabular font-semibold">HOST_LAN_IP</code>{' '}
                to your private LAN IPv4, e.g. <code className="font-mono-tabular">192.168.1.42</code>), then click{' '}
                <strong>Re-check Network</strong>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadAll}
            disabled={checkingNetwork}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 shrink-0 self-start sm:self-center"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingNetwork ? 'animate-spin' : ''}`} />
            {checkingNetwork ? 'Checking...' : 'Re-check Network'}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: QR Device Pairing & Network Diagnostics */}
        <section className="lg:col-span-5 rounded-lg border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Pair Android Phone</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Generates a 3-minute single-use v1 pairing QR with verified private LAN IPv4 HTTPS endpoints &amp; SPKI pin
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
                <div className="mt-2 w-full space-y-1 text-center">
                  {pairing.qr_payload.urls.map((u) => (
                    <p key={u} className="font-mono-tabular text-[11px] text-slate-700 break-all">
                      {u}
                    </p>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={handleGeneratePairing}
                disabled={creatingPair || !canGenerateQr}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Generate Fresh Code
              </button>
            </div>
          ) : (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-6 text-center space-y-3">
              <p className="text-xs leading-relaxed text-slate-600">
                {canGenerateQr
                  ? 'Open Happy Pharmacy Khata on your Android phone (on the same shop Wi-Fi) and scan the QR code to pair securely with persistent device credentials.'
                  : 'Connect this laptop to a private Wi-Fi or Ethernet network with Local HTTPS enabled to generate a pairing QR code.'}
              </p>
              <button
                type="button"
                onClick={handleGeneratePairing}
                disabled={creatingPair || !canGenerateQr}
                className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <QrCode className="h-3.5 w-3.5" />
                {creatingPair ? 'Generating...' : 'Generate Pairing QR Code'}
              </button>
            </div>
          )}

          {/* Wi-Fi, HTTPS & TLS Certificate Diagnostics */}
          {network && (
            <div className="space-y-3 border-t border-slate-200 pt-4 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">Pairing Diagnostics</span>
                <button
                  type="button"
                  onClick={loadAll}
                  disabled={checkingNetwork}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:text-teal-800"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingNetwork ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>

              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Usable LAN IPv4</span>
                  {hasUsableLanIp ? (
                    <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Detected
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Not Detected
                    </span>
                  )}
                </div>

                <div className="flex items-start justify-between gap-2">
                  <span className="text-slate-600 shrink-0">Detected LAN IP(s)</span>
                  {lanInterfaces.length > 0 ? (
                    <div className="text-right space-y-0.5">
                      {lanInterfaces.map((iface) => (
                        <div key={`${iface.name}-${iface.address}`} className="font-mono-tabular text-slate-900">
                          {iface.address}{' '}
                          <span className="font-sans text-[11px] text-slate-500">
                            ({iface.is_override ? 'HOST_LAN_IP' : iface.name})
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <span className="font-mono-tabular text-slate-500">None</span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">HTTPS Pairing URL</span>
                  {pairingUrl ? (
                    <button
                      type="button"
                      onClick={() => copyValue('url', pairingUrl)}
                      className="inline-flex items-center gap-1 font-mono-tabular text-teal-700 hover:text-teal-800"
                    >
                      {pairingUrl}
                      {copiedKey === 'url' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    </button>
                  ) : (
                    <span className="font-mono-tabular text-slate-500">Unavailable</span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">HTTPS Listener</span>
                  <span className="font-mono-tabular text-slate-900">
                    {httpsEnabled ? `0.0.0.0:${httpsPort} (Active)` : `Port ${httpsPort} (Disabled)`}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-2">
                  <span className="text-slate-600 shrink-0">TLS Certificate</span>
                  <div className="text-right">
                    <p
                      className={
                        !hasUsableLanIp || network.cert_covers_lan_ip
                          ? 'font-medium text-emerald-700'
                          : 'font-medium text-amber-700'
                      }
                    >
                      {network.cert_status === 'REGENERATED' ? 'Valid (Refreshed)' : 'Valid'}
                      {hasUsableLanIp && (network.cert_covers_lan_ip ? ' · SAN matches LAN IP' : ' · SAN refresh pending')}
                    </p>
                    <p className="font-mono-tabular text-[10px] text-slate-500">
                      SAN IPs: {certSanIps.length > 0 ? certSanIps.join(', ') : '127.0.0.1 only'}
                      {network.cert_valid_until
                        ? ` · Valid until ${new Date(network.cert_valid_until).toLocaleDateString()}`
                        : ''}
                    </p>
                  </div>
                </div>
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
                {devices.map((dev) => {
                  const ackedCursor = dev.last_acked_cursor ?? dev.last_cursor ?? 0;
                  const pendingChanges = dev.pending_changes ?? Math.max(0, (network?.latest_cursor ?? 0) - ackedCursor);
                  const mode = dev.connection_mode ?? (dev.revoked_at ? 'REVOKED' : dev.is_online ? 'SSE_LIVE' : 'STANDBY');
                  const statusLabel =
                    mode === 'SSE_LIVE'
                      ? 'Online · Live SSE'
                      : mode === 'REST_ACTIVE'
                        ? 'Active · REST Sync'
                        : mode === 'REVOKED'
                          ? 'Revoked'
                          : 'Standby';
                  const statusClass =
                    mode === 'SSE_LIVE'
                      ? 'font-medium text-emerald-700'
                      : mode === 'REST_ACTIVE'
                        ? 'font-medium text-teal-700'
                        : mode === 'REVOKED'
                          ? 'font-medium text-red-700'
                          : 'text-slate-500';
                  return (
                    <div key={dev.id} className="px-5 py-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900">
                            {dev.device_name}{' '}
                            <span className="font-normal text-slate-500">· {dev.platform}</span>
                          </p>
                          <p className="mt-0.5 font-mono-tabular text-[11px] text-slate-500">
                            Token {dev.token_prefix}… · Acked cursor #{ackedCursor}
                            {!dev.revoked_at && pendingChanges > 0 ? (
                              <span className="text-amber-700 font-semibold"> ({pendingChanges} behind)</span>
                            ) : !dev.revoked_at ? (
                              <span className="text-emerald-700"> (up to date)</span>
                            ) : null}
                          </p>
                          <p className="mt-0.5 font-mono-tabular text-[11px] text-slate-400">
                            Last sync {dev.last_sync_at ? new Date(dev.last_sync_at).toLocaleString() : 'Not yet synced'} · Last seen{' '}
                            {dev.last_seen_at ? new Date(dev.last_seen_at).toLocaleString() : 'Never'}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          {dev.revoked_at ? (
                            <span className="font-medium text-red-700">Revoked</span>
                          ) : (
                            <>
                              <span className={statusClass}>{statusLabel}</span>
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
                      {dev.last_error && !dev.revoked_at && (
                        <div className="rounded border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800">
                          <strong>Last sync error:</strong> {dev.last_error}
                          {dev.last_error_at ? ` (${new Date(dev.last_error_at).toLocaleTimeString()})` : ''}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {syncErrors.length > 0 && (
            <section className="rounded-lg border border-amber-200 bg-white">
              <div className="border-b border-amber-200 bg-amber-50/60 px-5 py-3 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-amber-900">Recent Sync Errors</h2>
                  <p className="text-xs text-amber-800">Recorded Android sync rejections or client-reported failures</p>
                </div>
                <span className="font-mono-tabular text-xs font-semibold text-amber-800">{syncErrors.length}</span>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs">
                {syncErrors.slice(0, 10).map((se) => (
                  <div key={se.id} className="px-5 py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono-tabular text-[11px] text-slate-700">
                        <span className="font-semibold text-red-700">{se.status_code} {se.error_code}</span>
                        <span className="mx-1.5 text-slate-300">·</span>
                        <span>{se.method} {se.path}</span>
                      </p>
                      <p className="mt-0.5 text-slate-600 break-words">{se.message}</p>
                    </div>
                    <span className="font-mono-tabular text-[11px] text-slate-400 shrink-0">
                      {new Date(se.created_at).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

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
                <strong>Portable Windows Launch (No Admin Needed):</strong> Run{' '}
                <code className="font-mono-tabular">run-happy-pharmacy-no-nodejs.bat</code> from your extracted folder.
                It uses an isolated portable Node.js runtime and preserves your SQLite ledger across restarts.
              </li>
              <li>
                <strong>Private Wi-Fi &amp; Windows Firewall (Port {httpsPort}):</strong> Set your shop Wi-Fi profile in
                Windows Settings to <strong>Private</strong>. When Windows Defender Firewall prompts for Node.js, allow{' '}
                <strong>Private networks</strong> so your Android phone can reach inbound TCP port{' '}
                <code className="font-mono-tabular">{httpsPort}</code> over local Wi-Fi—never allow Public networks.
              </li>
              <li>
                <strong>Automatic IP SAN Refresh &amp; Stable SPKI Pin:</strong> Pairing QR codes use only your
                laptop&apos;s real private Wi-Fi/Ethernet IPv4 address. If your router assigns a new IP later, the local
                HTTPS certificate refreshes its IP SAN automatically while reusing the same server key—so your paired
                Android device&apos;s SPKI pin stays valid across IP changes and restarts.
              </li>
              <li>
                <strong>Stable IP Address:</strong> Reserve a static LAN IP for this laptop in your shop Wi-Fi
                router&apos;s DHCP table (e.g. <code className="font-mono-tabular">192.168.1.50</code>) so Android
                reconnects immediately after router power cuts.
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
