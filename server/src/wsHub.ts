import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientToServerMessage, ServerToClientMessage } from '@twse/shared';

export type InitPayloadProvider = () => Extract<ServerToClientMessage, { type: 'init' }>;
export type SubscribeHandler = (symbols: string[]) => void;

export class WsRelayHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<WebSocket>();
  private readonly getInitPayload: InitPayloadProvider;
  private readonly onSubscribe?: SubscribeHandler;

  constructor(
    server: HttpServer,
    getInitPayload: InitPayloadProvider,
    onSubscribe?: SubscribeHandler,
  ) {
    this.getInitPayload = getInitPayload;
    this.onSubscribe = onSubscribe;
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (socket) => {
      this.clients.add(socket);

      // Push initial snapshot immediately
      this.sendTo(socket, this.getInitPayload());

      socket.on('message', (raw) => {
        this.handleClientMessage(socket, raw);
      });

      socket.on('close', () => {
        this.clients.delete(socket);
      });

      socket.on('error', () => {
        this.clients.delete(socket);
      });
    });
  }

  getClientCount(): number {
    return this.clients.size;
  }

  broadcast(message: ServerToClientMessage): void {
    if (this.clients.size === 0) return;
    const payload = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(payload);
        } catch {
          // ignore broken pipe; close event will clean up
        }
      }
    }
  }

  async close(): Promise<void> {
    for (const client of this.clients) {
      try {
        client.close(1001, 'server shutting down');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private sendTo(socket: WebSocket, message: ServerToClientMessage): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // ignore
    }
  }

  private handleClientMessage(socket: WebSocket, raw: unknown): void {
    let text: string;
    if (typeof raw === 'string') {
      text = raw;
    } else if (Buffer.isBuffer(raw)) {
      text = raw.toString('utf8');
    } else {
      text = String(raw);
    }

    let msg: ClientToServerMessage;
    try {
      msg = JSON.parse(text) as ClientToServerMessage;
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      this.sendTo(socket, { type: 'pong', time: Date.now() });
      return;
    }

    if (msg.type === 'subscribe' && Array.isArray(msg.symbols)) {
      this.onSubscribe?.(msg.symbols);
    }
  }
}
