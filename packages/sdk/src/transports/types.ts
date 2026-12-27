import type { GatewayPayload } from '../types.js';

export type TransportEventHandler = (payload: GatewayPayload) => Promise<void> | void;

export interface QQBotTransport {
  readonly mode: 'mock' | 'websocket' | 'webhook';
  start(onEvent: TransportEventHandler): Promise<void>;
  stop(): Promise<void>;
  isConnected(): boolean;
}
