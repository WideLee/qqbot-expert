import WebSocket from 'ws';
import type { QQBotClient } from '../client.js';
import { GatewayError } from '../errors.js';
import { DEFAULT_USER_AGENT } from '../version.js';
import {
  DefaultIntents,
  GatewayCloseCode,
  GatewayOpCode,
  type GatewayPayload,
  type SessionPersistence,
} from '../types.js';
import type { QQBotTransport, TransportEventHandler } from './types.js';

export interface WebSocketDisconnectEvent {
  code: number;
  reason: string;
  willReconnect: boolean;
  fatal: boolean;
}

export interface WebSocketConnectionState {
  connected: boolean;
  sessionId: string | null;
  lastSeq: number | null;
  lastHeartbeatLatencyMs: number | null;
  reconnectAttempt: number;
}

export interface WebSocketTransportOptions {
  client: QQBotClient;
  userAgent?: string;
  intents?: number;
  sessionPersistence?: SessionPersistence;
  reconnectDelaysMs?: number[];
  maxReconnectAttempts?: number;
  maxReconnectDelayMs?: number;
  handshakeTimeoutMs?: number;
  invalidSessionDelayMs?: number;
  firstHeartbeatJitter?: boolean;
  heartbeatIntervalOverrideMs?: number;
  onReady?: (data: Record<string, unknown>) => void;
  onResumed?: (data: Record<string, unknown>) => void;
  onHeartbeat?: (latencyMs: number) => void;
  onDisconnected?: (event: WebSocketDisconnectEvent) => void;
  onError?: (err: Error) => void;
}

const DEFAULT_RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000, 60_000];
const RATE_LIMIT_DELAY_MS = 60_000;
const QUICK_DISCONNECT_THRESHOLD_MS = 5000;
const MAX_QUICK_DISCONNECT_COUNT = 3;
const DEFAULT_INVALID_SESSION_DELAY_MS = 3000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;

export class WebSocketTransport implements QQBotTransport {
  public readonly mode = 'websocket' as const;
  private readonly client: QQBotClient;
  private readonly userAgent: string;
  private readonly intents: number;
  private readonly sessionPersistence?: SessionPersistence;
  private readonly reconnectDelaysMs: number[];
  private readonly maxReconnectAttempts: number;
  private readonly handshakeTimeoutMs: number;
  private readonly invalidSessionDelayMs: number;
  private readonly firstHeartbeatJitter: boolean;
  private readonly heartbeatIntervalOverrideMs?: number;
  private readonly onReady?: (data: Record<string, unknown>) => void;
  private readonly onResumed?: (data: Record<string, unknown>) => void;
  private readonly onHeartbeat?: (latencyMs: number) => void;
  private readonly onDisconnected?: (event: WebSocketDisconnectEvent) => void;
  private readonly onError?: (err: Error) => void;

  private currentWs: WebSocket | null = null;
  private onEvent: TransportEventHandler | null = null;
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private firstBeatTimer: NodeJS.Timeout | null = null;
  private zombieWatchdog: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;

  private heartbeatIntervalMs = 0;
  private awaitingHeartbeatAck = false;
  private lastHeartbeatSentAt = 0;
  private lastHeartbeatLatencyMs: number | null = null;

  private stopped = true;
  private connected = false;
  private isConnecting = false;
  private lastSeq: number | null = null;
  private sessionId: string | null = null;
  private reconnectAttempt = 0;
  private lastSocketOpenAt = 0;
  private quickDisconnectCount = 0;
  private shouldRefreshToken = false;

  constructor(options: WebSocketTransportOptions) {
    this.client = options.client;
    this.userAgent =
      options.userAgent?.trim() ||
      (typeof options.client.getUserAgent === 'function' ? options.client.getUserAgent() : '') ||
      DEFAULT_USER_AGENT;
    this.intents = options.intents ?? (DefaultIntents.GROUP_AND_C2C_EVENT | DefaultIntents.INTERACTION);
    this.sessionPersistence = options.sessionPersistence;
    this.reconnectDelaysMs =
      options.reconnectDelaysMs && options.reconnectDelaysMs.length > 0
        ? [...options.reconnectDelaysMs]
        : options.maxReconnectDelayMs !== undefined
          ? [1000, 2000, Math.min(5000, options.maxReconnectDelayMs), options.maxReconnectDelayMs]
          : DEFAULT_RECONNECT_DELAYS_MS;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? Number.POSITIVE_INFINITY;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.invalidSessionDelayMs = options.invalidSessionDelayMs ?? DEFAULT_INVALID_SESSION_DELAY_MS;
    this.firstHeartbeatJitter = options.firstHeartbeatJitter ?? true;
    this.heartbeatIntervalOverrideMs = options.heartbeatIntervalOverrideMs;
    this.onReady = options.onReady;
    this.onResumed = options.onResumed;
    this.onHeartbeat = options.onHeartbeat;
    this.onDisconnected = options.onDisconnected;
    this.onError = options.onError;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getConnectionState(): WebSocketConnectionState {
    return {
      connected: this.connected,
      sessionId: this.sessionId,
      lastSeq: this.lastSeq,
      lastHeartbeatLatencyMs: this.lastHeartbeatLatencyMs,
      reconnectAttempt: this.reconnectAttempt,
    };
  }

  public async start(onEvent: TransportEventHandler): Promise<void> {
    this.onEvent = onEvent;
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.quickDisconnectCount = 0;
    this.restoreSession();
    await this.connect();
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.connected = false;
    this.clearReconnectTimer();
    this.cleanupSocket();
  }

  private restoreSession(): void {
    const saved = this.sessionPersistence?.load();
    if (saved && saved.sessionId) {
      this.sessionId = saved.sessionId;
      this.lastSeq = saved.lastSeq ?? null;
    }
  }

  private saveSession(): void {
    if (!this.sessionId || !this.sessionPersistence) return;
    try {
      void Promise.resolve(
        this.sessionPersistence.save({
          sessionId: this.sessionId,
          lastSeq: this.lastSeq,
        }),
      ).catch(() => {});
    } catch {
      // Never break WS loop on persistence errors
    }
  }

  private resetSession(): void {
    this.sessionId = null;
    this.lastSeq = null;
    try {
      void Promise.resolve(this.sessionPersistence?.clear()).catch(() => {});
    } catch {
      // ignore
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private cleanupSocket(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    if (this.firstBeatTimer) {
      clearTimeout(this.firstBeatTimer);
      this.firstBeatTimer = null;
    }
    if (this.zombieWatchdog) {
      clearTimeout(this.zombieWatchdog);
      this.zombieWatchdog = null;
    }
    this.awaitingHeartbeatAck = false;
    this.lastHeartbeatSentAt = 0;

    const ws = this.currentWs;
    this.currentWs = null;
    this.isConnecting = false;
    if (ws) {
      ws.removeAllListeners();
      if (ws.readyState !== WebSocket.CLOSED) {
        ws.terminate();
      }
    }
  }

  private safeNotify(fn?: () => void): void {
    if (!fn) return;
    try {
      fn();
    } catch {
      // Callback exceptions must not stall gateway loop
    }
  }

  private scheduleReconnect(customDelayMs?: number, closeCode?: number): boolean {
    if (this.stopped) return false;
    if (this.reconnectAttempt >= this.maxReconnectAttempts) {
      const err = new GatewayError(
        `Max reconnect attempts reached (${this.maxReconnectAttempts})`,
        'RETRY_EXHAUSTED',
        closeCode,
      );
      this.safeNotify(() => this.onError?.(err));
      return false;
    }
    this.clearReconnectTimer();
    const delay =
      customDelayMs ??
      this.reconnectDelaysMs[Math.min(this.reconnectAttempt, this.reconnectDelaysMs.length - 1)];
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        this.safeNotify(() => this.onError?.(error));
        this.scheduleReconnect();
      });
    }, delay);
    this.reconnectTimer.unref?.();
    return true;
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.isConnecting) return;
    this.cleanupSocket();
    this.isConnecting = true;

    try {
      if (this.shouldRefreshToken) {
        this.client.invalidateToken();
        this.shouldRefreshToken = false;
      }
      const { url } = await this.client.getGatewayUrl();
      if (this.stopped) return;
      const token = await this.client.getAccessToken();
      if (this.stopped) return;

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(url, {
          handshakeTimeout: this.handshakeTimeoutMs,
          headers: { 'User-Agent': this.userAgent },
        });
        this.currentWs = ws;
        let settled = false;

        ws.on('open', () => {
          if (ws !== this.currentWs) return;
          this.isConnecting = false;
          this.lastSocketOpenAt = Date.now();
          if (!settled) {
            settled = true;
            resolve();
          }
        });

        ws.on('message', (data) => {
          if (ws !== this.currentWs) return;
          const text = typeof data === 'string' ? data : data.toString('utf8');
          let payload: GatewayPayload;
          try {
            payload = JSON.parse(text) as GatewayPayload;
          } catch {
            return;
          }
          this.handlePayload(ws, payload, token);
        });

        ws.on('close', (code, reasonBuf) => {
          if (ws !== this.currentWs) return;
          const reason = reasonBuf.toString('utf8');
          this.connected = false;
          this.isConnecting = false;
          this.handleClose(code, reason);
          if (!settled) {
            settled = true;
            resolve();
          }
        });

        ws.on('error', (err) => {
          if (ws !== this.currentWs) return;
          const error = err instanceof Error ? err : new Error(String(err));
          this.safeNotify(() => this.onError?.(error));
          if (!settled) {
            settled = true;
            reject(error);
          }
        });
      });
    } catch (err) {
      this.isConnecting = false;
      throw err;
    }
  }

  private handlePayload(ws: WebSocket, payload: GatewayPayload, token: string): void {
    if (typeof payload.s === 'number') {
      this.lastSeq = payload.s;
      this.saveSession();
    }

    switch (payload.op) {
      case GatewayOpCode.Hello: {
        this.handleHello(ws, payload.d, token);
        break;
      }

      case GatewayOpCode.HeartbeatAck: {
        this.awaitingHeartbeatAck = false;
        if (this.lastHeartbeatSentAt > 0) {
          const latency = Math.max(0, Date.now() - this.lastHeartbeatSentAt);
          this.lastHeartbeatLatencyMs = latency;
          this.lastHeartbeatSentAt = 0;
          this.safeNotify(() => this.onHeartbeat?.(latency));
        }
        break;
      }

      case GatewayOpCode.Dispatch: {
        if (payload.t === 'READY') {
          this.connected = true;
          this.reconnectAttempt = 0;
          this.quickDisconnectCount = 0;
          const sid = (payload.d as { session_id?: string })?.session_id;
          if (sid) {
            this.sessionId = sid;
            this.saveSession();
          }
          this.safeNotify(() => this.onReady?.((payload.d ?? {}) as Record<string, unknown>));
          return;
        }
        if (payload.t === 'RESUMED') {
          this.connected = true;
          this.reconnectAttempt = 0;
          this.quickDisconnectCount = 0;
          this.saveSession();
          this.safeNotify(() => this.onResumed?.((payload.d ?? {}) as Record<string, unknown>));
          return;
        }
        if (this.onEvent) {
          void Promise.resolve(this.onEvent(payload)).catch(() => {
            // errors are recorded by the runtime handler
          });
        }
        break;
      }

      case GatewayOpCode.Reconnect: {
        this.connected = false;
        this.cleanupSocket();
        const willReconnect = this.scheduleReconnect(undefined, GatewayCloseCode.NORMAL);
        this.safeNotify(() =>
          this.onDisconnected?.({
            code: GatewayCloseCode.NORMAL,
            reason: 'Gateway requested reconnect (Op7)',
            willReconnect,
            fatal: false,
          }),
        );
        break;
      }

      case GatewayOpCode.InvalidSession: {
        const resumable = Boolean(payload.d);
        if (!resumable) {
          this.resetSession();
          this.shouldRefreshToken = true;
        }
        this.connected = false;
        this.cleanupSocket();
        const willReconnect = this.scheduleReconnect(this.invalidSessionDelayMs, GatewayCloseCode.INVALID_SESSION);
        this.safeNotify(() =>
          this.onDisconnected?.({
            code: GatewayCloseCode.INVALID_SESSION,
            reason: resumable ? 'Invalid session (resumable)' : 'Invalid session (re-identify)',
            willReconnect,
            fatal: false,
          }),
        );
        break;
      }

      default:
        break;
    }
  }

  private handleHello(ws: WebSocket, d: unknown, token: string): void {
    const rawInterval = (d as { heartbeat_interval?: number | string } | null)?.heartbeat_interval;
    const parsedInterval = typeof rawInterval === 'string' ? Number(rawInterval.trim()) : rawInterval;
    const interval =
      this.heartbeatIntervalOverrideMs ??
      (typeof parsedInterval === 'number' && Number.isFinite(parsedInterval) && parsedInterval > 0
        ? parsedInterval
        : null);

    if (interval === null) {
      this.cleanupSocket();
      const willReconnect = this.scheduleReconnect();
      this.safeNotify(() =>
        this.onDisconnected?.({
          code: GatewayCloseCode.NORMAL,
          reason: 'Invalid HELLO heartbeat_interval',
          willReconnect,
          fatal: false,
        }),
      );
      return;
    }

    if (this.sessionId && this.lastSeq !== null) {
      ws.send(
        JSON.stringify({
          op: GatewayOpCode.Resume,
          d: {
            token: `QQBot ${token}`,
            session_id: this.sessionId,
            seq: this.lastSeq,
          },
        }),
      );
    } else {
      ws.send(
        JSON.stringify({
          op: GatewayOpCode.Identify,
          d: {
            token: `QQBot ${token}`,
            intents: this.intents,
            shard: [0, 1],
            properties: {
              $os: process.platform,
              $browser: this.userAgent,
              $device: this.userAgent,
            },
          },
        }),
      );
    }

    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
    if (this.firstBeatTimer) clearTimeout(this.firstBeatTimer);
    this.heartbeatIntervalMs = interval;
    this.awaitingHeartbeatAck = false;

    if (this.firstHeartbeatJitter) {
      const jitter = Math.max(1, Math.floor(Math.random() * interval));
      this.firstBeatTimer = setTimeout(() => {
        this.firstBeatTimer = null;
        if (ws === this.currentWs && ws.readyState === WebSocket.OPEN) {
          this.sendHeartbeat(ws);
        }
      }, jitter);
      this.firstBeatTimer.unref?.();
    }

    this.heartbeatInterval = setInterval(() => {
      if (ws !== this.currentWs || ws.readyState !== WebSocket.OPEN) return;
      this.sendHeartbeat(ws);
    }, interval);
    this.heartbeatInterval.unref?.();
  }

  private sendHeartbeat(ws: WebSocket): void {
    if (this.awaitingHeartbeatAck) {
      // Zombie link: close with 4009 so session is kept server-side for RESUME
      ws.close(GatewayCloseCode.SESSION_TIMEOUT, 'heartbeat ACK timeout');
      if (this.zombieWatchdog) clearTimeout(this.zombieWatchdog);
      this.zombieWatchdog = setTimeout(() => {
        this.zombieWatchdog = null;
        if (ws.readyState !== WebSocket.CLOSED) {
          ws.terminate();
        }
      }, Math.max(1000, Math.min(this.heartbeatIntervalMs, 5000)));
      this.zombieWatchdog.unref?.();
      return;
    }

    this.awaitingHeartbeatAck = true;
    this.lastHeartbeatSentAt = Date.now();
    ws.send(
      JSON.stringify({
        op: GatewayOpCode.Heartbeat,
        d: this.lastSeq,
      }),
    );
  }

  private handleClose(code: number, reason: string): void {
    this.cleanupSocket();

    // Fatal close codes: bot offline / sandbox-only (4914) or banned (4915)
    if (code === GatewayCloseCode.INSUFFICIENT_INTENTS || code === GatewayCloseCode.DISALLOWED_INTENTS) {
      const label = code === GatewayCloseCode.INSUFFICIENT_INTENTS ? 'offline/sandbox-only' : 'banned';
      const err = new GatewayError(`Gateway closed (${code}): ${label}`, 'FATAL_CLOSE', code);
      this.safeNotify(() =>
        this.onDisconnected?.({
          code,
          reason: label,
          willReconnect: false,
          fatal: true,
        }),
      );
      this.safeNotify(() => this.onError?.(err));
      return;
    }

    let customDelayMs: number | undefined;
    let disconnectReason = reason || `close code ${code}`;

    if (code === GatewayCloseCode.AUTH_FAILED) {
      this.shouldRefreshToken = true;
      disconnectReason = 'invalid token (4004)';
    } else if (code === GatewayCloseCode.RATE_LIMITED) {
      customDelayMs = RATE_LIMIT_DELAY_MS;
      disconnectReason = 'rate limited (4008)';
    } else if (code === GatewayCloseCode.SESSION_TIMEOUT) {
      // Preserve session_id + seq so reconnect executes RESUME
      disconnectReason = 'server requested reconnect (4009)';
    } else if (
      code === GatewayCloseCode.INVALID_SESSION ||
      code === GatewayCloseCode.SEQ_OUT_OF_RANGE ||
      (code >= GatewayCloseCode.SERVER_ERROR_START && code <= GatewayCloseCode.SERVER_ERROR_END)
    ) {
      this.resetSession();
      this.shouldRefreshToken = true;
      disconnectReason = `reset session (${code})`;
    } else if (this.lastSocketOpenAt > 0 && Date.now() - this.lastSocketOpenAt < QUICK_DISCONNECT_THRESHOLD_MS) {
      this.quickDisconnectCount += 1;
      if (this.quickDisconnectCount >= MAX_QUICK_DISCONNECT_COUNT) {
        this.quickDisconnectCount = 0;
        customDelayMs = RATE_LIMIT_DELAY_MS;
        disconnectReason = 'too many quick disconnects';
      }
    } else {
      this.quickDisconnectCount = 0;
    }

    const willReconnect = this.scheduleReconnect(customDelayMs, code);
    this.safeNotify(() =>
      this.onDisconnected?.({
        code,
        reason: disconnectReason,
        willReconnect,
        fatal: false,
      }),
    );
  }
}
