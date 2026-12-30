import crypto from 'node:crypto';
import type { FetchLike } from '../types.js';
import { DEFAULT_USER_AGENT } from '../version.js';

export type QQBotAuthEnv = 'production' | 'test';

export const QrBindStatus = {
  NONE: 0,
  PENDING: 1,
  COMPLETED: 2,
  EXPIRED: 3,
} as const;

export type QrBindStatusValue = (typeof QrBindStatus)[keyof typeof QrBindStatus];

export interface QrBindTaskResult {
  taskId: string;
  key: string;
  connectUrl: string;
}

export interface PollQrBindResultOk {
  status: QrBindStatusValue;
  botAppId: string;
  botEncryptSecret: string;
  userOpenid?: string;
}

export interface QrConnectCredentials {
  appId: string;
  appSecret: string;
  userOpenid?: string;
}

export interface QrConnectCallbacks {
  onSuccess: (credentials: QrConnectCredentials[]) => void;
  onFailure: (error: Error) => void;
  onQrDisplayed?: (url: string, taskId: string) => void;
  onQrExpired?: () => void;
}

export interface QrConnectOptions {
  env?: QQBotAuthEnv;
  source?: string;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

const AUTH_HOSTS: Record<QQBotAuthEnv, string> = {
  production: 'q.qq.com',
  test: 'test.q.qq.com',
};

export function getQQBotAuthHost(env: QQBotAuthEnv = 'production'): string {
  return AUTH_HOSTS[env];
}

export function generateBindKey(): string {
  return crypto.randomBytes(32).toString('base64');
}

/**
 * Decrypt AES-256-GCM encrypted bot secret returned by q.qq.com/lite/poll_bind_result.
 * Format: IV (12 bytes) + ciphertext (N bytes) + AuthTag (16 bytes).
 */
export function decryptQrBindSecret(encryptedBase64: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64');
  const buf = Buffer.from(encryptedBase64, 'base64');
  if (key.length !== 32) {
    throw new Error(`Invalid bind key length: expected 32 bytes, got ${key.length}`);
  }
  if (buf.length <= 28) {
    throw new Error('Encrypted secret payload is too short');
  }
  const iv = buf.subarray(0, 12);
  const authTag = buf.subarray(buf.length - 16);
  const ciphertext = buf.subarray(12, buf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function buildQrConnectUrl(taskId: string, source = 'qqbot-expert'): string {
  return `https://q.qq.com/qqbot/openclaw/connect.html?task_id=${encodeURIComponent(taskId)}&source=${encodeURIComponent(source)}&_wv=2`;
}

async function postJson<T>(url: string, body: Record<string, unknown>, fetchImpl?: FetchLike): Promise<T> {
  const impl = fetchImpl ?? (globalThis.fetch.bind(globalThis) as unknown as FetchLike);
  const response = await impl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': DEFAULT_USER_AGENT,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }
  const text = await response.text();
  return JSON.parse(text) as T;
}

export async function createQrBindTask(opts: {
  env?: QQBotAuthEnv;
  source?: string;
  fetchImpl?: FetchLike;
} = {}): Promise<QrBindTaskResult> {
  const env = opts.env ?? 'production';
  const host = getQQBotAuthHost(env);
  const key = generateBindKey();
  const data = await postJson<{
    retcode: number;
    msg?: string;
    data?: { task_id?: string };
  }>(`https://${host}/lite/create_bind_task`, { key }, opts.fetchImpl);

  if (data.retcode !== 0) {
    throw new Error(data.msg ?? `create_bind_task failed (retcode=${data.retcode})`);
  }
  const taskId = data.data?.task_id;
  if (!taskId) {
    throw new Error('create_bind_task: missing task_id');
  }
  return {
    taskId,
    key,
    connectUrl: buildQrConnectUrl(taskId, opts.source ?? 'qqbot-expert'),
  };
}

export async function pollQrBindResult(
  taskId: string,
  opts: { env?: QQBotAuthEnv; fetchImpl?: FetchLike } = {},
): Promise<PollQrBindResultOk> {
  const env = opts.env ?? 'production';
  const host = getQQBotAuthHost(env);
  const data = await postJson<{
    retcode: number;
    msg?: string;
    data?: {
      status?: QrBindStatusValue;
      bot_appid?: string | number;
      bot_encrypt_secret?: string;
      user_openid?: string;
    };
  }>(`https://${host}/lite/poll_bind_result`, { task_id: taskId }, opts.fetchImpl);

  if (data.retcode !== 0) {
    throw new Error(data.msg ?? `poll_bind_result failed (retcode=${data.retcode})`);
  }
  return {
    status: data.data?.status ?? QrBindStatus.NONE,
    botAppId: String(data.data?.bot_appid ?? ''),
    botEncryptSecret: data.data?.bot_encrypt_secret ?? '',
    userOpenid: data.data?.user_openid || undefined,
  };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Starts a QR scan authorization loop matching official @tencent-connect/qqbot-connector.
 * Automatically recreates the task when expired. Returns a dispose() function to cancel.
 */
export function startQrConnect(callbacks: QrConnectCallbacks, options: QrConnectOptions = {}): () => void {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const pollIntervalMs = options.pollIntervalMs ?? 2000;

  void (async () => {
    while (!signal.aborted) {
      const task = await createQrBindTask({
        env: options.env,
        source: options.source,
        fetchImpl: options.fetchImpl,
      });
      callbacks.onQrDisplayed?.(task.connectUrl, task.taskId);

      let expired = false;
      while (!signal.aborted) {
        let polled: PollQrBindResultOk;
        try {
          polled = await pollQrBindResult(task.taskId, {
            env: options.env,
            fetchImpl: options.fetchImpl,
          });
        } catch {
          await sleepWithAbort(pollIntervalMs, signal);
          continue;
        }

        if (polled.status === QrBindStatus.COMPLETED) {
          const appSecret = decryptQrBindSecret(polled.botEncryptSecret, task.key);
          callbacks.onSuccess([
            {
              appId: polled.botAppId,
              appSecret,
              userOpenid: polled.userOpenid,
            },
          ]);
          return;
        }
        if (polled.status === QrBindStatus.EXPIRED) {
          expired = true;
          break;
        }
        await sleepWithAbort(pollIntervalMs, signal);
      }

      if (expired) {
        callbacks.onQrExpired?.();
      }
    }
    throw new DOMException('Aborted', 'AbortError');
  })().catch((err) => {
    if (err instanceof DOMException && err.name === 'AbortError') {
      callbacks.onFailure(new Error('已取消'));
      return;
    }
    callbacks.onFailure(err instanceof Error ? err : new Error(String(err)));
  });

  return () => controller.abort();
}
