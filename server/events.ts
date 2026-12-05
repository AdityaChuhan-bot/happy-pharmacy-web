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
      this.broadcast('heartbeat', { ts: new Date().toISOString() });
    }, 25000);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  public addClient(clientId: string, deviceId: string, res: Response, latestCursor: number): void {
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

    this.sendToClient(res, 'connected', {
      client_id: clientId,
      latest_cursor: latestCursor,
      server_time: new Date().toISOString(),
    });

    this.broadcast('device:status', {
      connected_clients: this.clients.size,
      active_device_ids: this.getActiveDeviceIds(),
    });
  }

  public removeClient(clientId: string): void {
    if (this.clients.delete(clientId)) {
      this.broadcast('device:status', {
        connected_clients: this.clients.size,
        active_device_ids: this.getActiveDeviceIds(),
      });
    }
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
    for (const [id, client] of this.clients.entries()) {
      try {
        this.sendToClient(client.res, eventName, data, cursorId);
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
