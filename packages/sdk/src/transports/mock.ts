import type { GatewayPayload } from '../types.js';
import type { QQBotTransport, TransportEventHandler } from './types.js';

export class MockTransport implements QQBotTransport {
  public readonly mode = 'mock' as const;
  private onEvent: TransportEventHandler | null = null;
  private active = false;

  public isConnected(): boolean {
    return this.active;
  }

  public async start(onEvent: TransportEventHandler): Promise<void> {
    this.onEvent = onEvent;
    this.active = true;
  }

  public async stop(): Promise<void> {
    this.active = false;
    this.onEvent = null;
  }

  public async emit(payload: GatewayPayload): Promise<void> {
    if (!this.onEvent) {
      throw new Error('MockTransport is not started');
    }
    await Promise.resolve(this.onEvent(payload));
  }
}
