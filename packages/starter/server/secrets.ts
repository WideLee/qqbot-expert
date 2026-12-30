import fs from 'node:fs';
import path from 'node:path';
import type { MaskedSecretInfo, SecretStore } from './types.js';

export const CORE_PROTECTED_SECRETS = new Set<string>([
  'qqbot_app_secret',
  'admin_session_secret',
  'admin_password_hash',
  'admin_access_token',
]);

export function isCoreProtectedSecret(key: string): boolean {
  return CORE_PROTECTED_SECRETS.has(key.trim().toLowerCase());
}

export function createScopedSecretStore(
  backing: SecretStore,
  pluginId: string,
  declaredKeys: string[],
): SecretStore {
  const allowed = new Set<string>();
  for (const key of declaredKeys) {
    const trimmed = String(key ?? '').trim();
    if (!trimmed) continue;
    if (isCoreProtectedSecret(trimmed)) {
      throw new Error(
        `[plugin-security] Plugin "${pluginId}" is forbidden from declaring protected secret "${trimmed}"`,
      );
    }
    allowed.add(trimmed);
  }

  const assertAllowed = (key: string): string => {
    const trimmed = String(key ?? '').trim();
    if (!trimmed || isCoreProtectedSecret(trimmed) || !allowed.has(trimmed)) {
      throw new Error(
        `[plugin-security] Plugin "${pluginId}" is not allowed to access secret "${trimmed}"`,
      );
    }
    return trimmed;
  };

  return {
    getSecret(key: string): string | null {
      return backing.getSecret(assertAllowed(key));
    },
    setSecret(key: string, value: string): void {
      backing.setSecret(assertAllowed(key), value);
    },
    deleteSecret(key: string): void {
      backing.deleteSecret(assertAllowed(key));
    },
    listMaskedSecrets(keys?: string[]): MaskedSecretInfo[] {
      const targetKeys =
        keys !== undefined
          ? keys.filter((k) => allowed.has(k) && !isCoreProtectedSecret(k))
          : Array.from(allowed);
      return backing.listMaskedSecrets(targetKeys);
    },
  };
}

export function maskSecretValue(value: string | null | undefined): string {
  if (!value) return '';
  if (value.length <= 6) return '••••••';
  return `${value.slice(0, 3)}••••••${value.slice(-3)}`;
}

export class FileSecretStore implements SecretStore {
  private readonly filePath: string;
  private cache: Record<string, string> = {};
  private lastMtimeMs = -1;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    this.reloadIfChanged();
  }

  private reloadIfChanged(): void {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.filePath);
    } catch {
      this.cache = {};
      this.lastMtimeMs = -1;
      return;
    }
    if (stat.mtimeMs === this.lastMtimeMs) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.cache = parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
      this.lastMtimeMs = stat.mtimeMs;
    } catch {
      this.cache = {};
      this.lastMtimeMs = stat.mtimeMs;
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2), { mode: 0o600 });
    try {
      this.lastMtimeMs = fs.statSync(this.filePath).mtimeMs;
    } catch {
      this.lastMtimeMs = -1;
    }
  }

  public getSecret(key: string): string | null {
    const fromEnv = process.env[`QQBOT_SECRET_${key.toUpperCase()}`];
    if (fromEnv && fromEnv.length > 0) return fromEnv;
    this.reloadIfChanged();
    const val = this.cache[key];
    return typeof val === 'string' && val.length > 0 ? val : null;
  }

  public setSecret(key: string, value: string): void {
    this.reloadIfChanged();
    this.cache[key] = value;
    this.persist();
  }

  public deleteSecret(key: string): void {
    this.reloadIfChanged();
    delete this.cache[key];
    this.persist();
  }

  public listMaskedSecrets(keys?: string[]): MaskedSecretInfo[] {
    this.reloadIfChanged();
    const allKeys = keys ?? Array.from(new Set(Object.keys(this.cache)));
    return allKeys.map((key) => {
      const val = this.getSecret(key);
      return {
        key,
        configured: Boolean(val),
        masked: maskSecretValue(val),
      };
    });
  }
}
