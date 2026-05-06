// Tiny Server-Sent Events hub. Clients subscribe via GET /api/events; the
// server publishes events with `publish('eventName', payload)` and the hub
// fans them out to every connected response stream. Includes a periodic
// heartbeat so intermediaries don't drop idle connections.

import { randomUUID } from 'node:crypto';

export class SseHub {
  constructor({ heartbeatMs = 25_000 } = {}) {
    this.clients = new Map();
    this.heartbeatMs = heartbeatMs;
    this.heartbeat = setInterval(() => {
      for (const { res } of this.clients.values()) {
        try {
          res.write(': heartbeat\n\n');
        } catch {
          // ignored — closed clients get reaped below
        }
      }
    }, this.heartbeatMs);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  attach(req, res) {
    const id = randomUUID();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 5000\n\n');
    res.write(`event: connected\ndata: ${JSON.stringify({ id, ts: new Date().toISOString() })}\n\n`);

    this.clients.set(id, { res });

    const cleanup = () => {
      this.clients.delete(id);
    };
    req.on('close', cleanup);
    req.on('end', cleanup);
    return id;
  }

  publish(event, payload) {
    const data = JSON.stringify({ ...payload, ts: new Date().toISOString() });
    for (const [id, { res }] of this.clients.entries()) {
      try {
        res.write(`event: ${event}\ndata: ${data}\n\n`);
      } catch {
        this.clients.delete(id);
      }
    }
  }

  close() {
    clearInterval(this.heartbeat);
    for (const { res } of this.clients.values()) {
      try { res.end(); } catch { /* noop */ }
    }
    this.clients.clear();
  }

  size() {
    return this.clients.size;
  }
}
