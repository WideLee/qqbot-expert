import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { GatewayOpCode, type GatewayPayload } from '../types.js';
import type { QQBotTransport, TransportEventHandler } from './types.js';

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * Per QQBot webhook spec: repeat clientSecret until >= 32 bytes, then slice first 32 bytes as Ed25519 seed.
 */
export function deriveEd25519Seed(clientSecret: string): Buffer {
  let seed = clientSecret;
  while (seed.length < 32) {
    seed += seed;
  }
  return Buffer.from(seed.slice(0, 32), 'utf8');
}

export function getEd25519KeyPair(clientSecret: string) {
  const seed = deriveEd25519Seed(clientSecret);
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  const privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey };
}

export function signWebhookMessage(clientSecret: string, timestamp: string, rawBody: string | Buffer): string {
  const { privateKey } = getEd25519KeyPair(clientSecret);
  const message = Buffer.concat([Buffer.from(timestamp, 'utf8'), Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8')]);
  return sign(null, message, privateKey).toString('hex');
}

export function verifyWebhookSignature(params: {
  clientSecret: string;
  timestamp: string;
  signatureHex: string;
  rawBody: string | Buffer;
}): boolean {
  if (!params.timestamp || !params.signatureHex) return false;
  let signatureBytes: Buffer;
  try {
    signatureBytes = Buffer.from(params.signatureHex, 'hex');
    if (signatureBytes.length !== 64) return false;
  } catch {
    return false;
  }
  const { publicKey } = getEd25519KeyPair(params.clientSecret);
  const message = Buffer.concat([
    Buffer.from(params.timestamp, 'utf8'),
    Buffer.isBuffer(params.rawBody) ? params.rawBody : Buffer.from(params.rawBody, 'utf8'),
  ]);
  return verify(null, message, publicKey, signatureBytes);
}

export interface WebhookHandleResult {
  status: number;
  body: Record<string, unknown>;
}

export class WebhookTransport implements QQBotTransport {
  public readonly mode = 'webhook' as const;
  private readonly clientSecret: string;
  private readonly verifySignature: boolean;
  private onEvent: TransportEventHandler | null = null;
  private active = false;

  constructor(options: { clientSecret: string; verifySignature?: boolean }) {
    this.clientSecret = options.clientSecret;
    this.verifySignature = options.verifySignature ?? true;
  }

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

  public async handleHttpRequest(params: {
    rawBody: string | Buffer;
    timestamp?: string;
    signature?: string;
  }): Promise<WebhookHandleResult> {
    const rawStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : params.rawBody;
    let payload: GatewayPayload;
    try {
      payload = JSON.parse(rawStr) as GatewayPayload;
    } catch {
      return { status: 400, body: { err_code: 400, message: 'Invalid JSON payload' } };
    }

    // Op13: callback URL validation
    if (payload.op === GatewayOpCode.CallbackUrlVerify) {
      const data = payload.d as { plain_token?: string; event_ts?: string };
      const plainToken = data?.plain_token ?? '';
      const eventTs = data?.event_ts ?? '';
      const signature = signWebhookMessage(this.clientSecret, eventTs, plainToken);
      return {
        status: 200,
        body: {
          plain_token: plainToken,
          signature,
        },
      };
    }

    if (this.verifySignature) {
      const ok = verifyWebhookSignature({
        clientSecret: this.clientSecret,
        timestamp: params.timestamp ?? '',
        signatureHex: params.signature ?? '',
        rawBody: params.rawBody,
      });
      if (!ok) {
        return { status: 401, body: { err_code: 401, message: 'Invalid Ed25519 signature' } };
      }
    }

    if (payload.op === GatewayOpCode.Dispatch && this.onEvent) {
      await Promise.resolve(this.onEvent(payload));
    }

    return {
      status: 200,
      body: { op: GatewayOpCode.HttpCallbackAck },
    };
  }
}
