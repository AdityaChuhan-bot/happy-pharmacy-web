import type { Response } from 'express';

interface SseClient {
  id: string;
  deviceId: string;
  res: Response;
  connectedAt: string;
}

export class SyncEventBus {
  private clients = new Map<string, SseClient>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.heartbeatTimer = setInterval(() => {
      const nowMs = Date.now();
      this.broadcast('heartbeat', { ts: new Date(nowMs).toISOString(), serverTimeMs: nowMs });
    }, 25000);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  public addClient(
    clientId: string,
    deviceId: string,
    res: Response,
    latestCursor: number,
    options?: {
      replayedEvents?: Array<{ cursor: number; data: Record<string, unknown> }>;
      catchUpRequired?: boolean;
      fromCursor?: number;
      missedCount?: number;
    },
  ): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    this.clients.set(clientId, {
      id: clientId,
      deviceId,
      res,
      connectedAt: new Date().toISOString(),
    });

    const nowMs = Date.now();
    const replayedEvents = options?.replayedEvents || [];
    const catchUpRequired = Boolean(options?.catchUpRequired);

    this.sendToClient(res, 'connected', {
      client_id: clientId,
      device_id: deviceId,
      latest_cursor: latestCursor,
      latestCursor,
      server_time: new Date(nowMs).toISOString(),
      serverTimeMs: nowMs,
      replayed_count: replayedEvents.length,
      replayedCount: replayedEvents.length,
      catch_up_required: catchUpRequired,
      catchUpRequired,
    });

    // Replay missed change events in cursor order when reconnecting with Last-Event-ID / sinceCursor
    for (const evt of replayedEvents) {
      this.sendToClient(res, 'change', evt.data, evt.cursor);
    }

    // Signal full incremental catch-up via REST when gap is too large for inline SSE replay
    if (catchUpRequired) {
      this.sendToClient(res, 'sync:catchup', {
        from_cursor: options?.fromCursor ?? 0,
        fromCursor: options?.fromCursor ?? 0,
        latest_cursor: latestCursor,
        latestCursor,
        missed_count: options?.missedCount ?? 0,
        missedCount: options?.missedCount ?? 0,
      });
    }

    this.broadcast('device:status', {
      connected_clients: this.clients.size,
      active_device_ids: this.getActiveDeviceIds(),
      device_id: deviceId,
      status: 'connected',
    });
  }

  public removeClient(clientId: string): void {
    const existing = this.clients.get(clientId);
    if (this.clients.delete(clientId)) {
      this.broadcast('device:status', {
        connected_clients: this.clients.size,
        active_device_ids: this.getActiveDeviceIds(),
        device_id: existing?.deviceId,
        status: 'disconnected',
      });
    }
  }

  /**
   * Immediately terminates all active SSE streams owned by a revoked paired device.
   */
  public disconnectDevice(deviceId: string): number {
    let closedCount = 0;
    for (const [id, client] of this.clients.entries()) {
      if (client.deviceId === deviceId) {
        try {
          this.sendToClient(client.res, 'revoked', {
            device_id: deviceId,
            deviceId,
            message: 'Device pairing was revoked on the desktop host.',
          });
          client.res.end();
        } catch {
          // ignore closed sockets
        }
        this.clients.delete(id);
        closedCount++;
      }
    }
    if (closedCount > 0) {
      this.broadcast('device:status', {
        connected_clients: this.clients.size,
        active_device_ids: this.getActiveDeviceIds(),
        revoked_device_id: deviceId,
      });
    }
    return closedCount;
  }

  public getConnectedCount(): number {
    return this.clients.size;
  }

  public getActiveDeviceIds(): string[] {
    return Array.from(new Set(Array.from(this.clients.values()).map((c) => c.deviceId)));
  }

  public isDeviceOnline(deviceId: string): boolean {
    for (const client of this.clients.values()) {
      if (client.deviceId === deviceId) return true;
    }
    return false;
  }

  public broadcast(eventName: string, data: Record<string, unknown>, cursorId?: number): void {
    const enrichedData =
      eventName === 'change'
        ? {
            ...data,
            serverRevision: data.serverRevision ?? data.cursor ?? cursorId,
            latestCursor: data.latestCursor ?? data.cursor ?? cursorId,
            entityType: data.entityType ?? data.entity_type,
            entityId: data.entityId ?? data.entity_id,
            sourceDeviceId: data.sourceDeviceId ?? data.source_device_id,
            changedAtMs: data.changedAtMs ?? Date.now(),
          }
        : data;

    for (const [id, client] of this.clients.entries()) {
      try {
        this.sendToClient(client.res, eventName, enrichedData, cursorId);
      } catch {
        this.clients.delete(id);
      }
    }
  }

  private sendToClient(
    res: Response,
    eventName: string,
    data: Record<string, unknown>,
    cursorId?: number,
  ): void {
    if (cursorId !== undefined) {
      res.write(`id: ${cursorId}\n`);
    }
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  public destroy(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore closed sockets
      }
    }
    this.clients.clear();
  }
}
