import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { WsEvent } from '../../shared/types.js';
import { isLoopbackAddress } from './config.js';

export class WsHub {
  private wss: WebSocketServer | null = null;

  attach(server: http.Server): void {
    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      verifyClient: (info, done) => {
        const ip = info.req.socket.remoteAddress;
        if (!isLoopbackAddress(ip)) {
          done(false, 403, 'Loopback access only');
          return;
        }
        done(true);
      },
    });
  }

  broadcast(event: WsEvent): void {
    if (!this.wss) return;
    const payload = JSON.stringify(event);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  close(): void {
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }
}
