import fs from 'node:fs';
import path from 'node:path';
import type { MediaStore } from '../types.js';

const SAFE_SEGMENT = /^[a-zA-Z0-9._-]+$/;

function contentTypeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.json') return 'application/json';
  return 'application/octet-stream';
}

export class LocalMediaStore implements MediaStore {
  public readonly driver = 'local' as const;
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  private resolveSafePath(namespace: string, filename: string): string {
    if (!SAFE_SEGMENT.test(namespace) || !SAFE_SEGMENT.test(filename)) {
      throw new Error('Invalid media namespace or filename');
    }
    const target = path.resolve(this.baseDir, namespace, filename);
    if (!target.startsWith(this.baseDir + path.sep)) {
      throw new Error('Media path traversal blocked');
    }
    return target;
  }

  public async save(params: {
    namespace: string;
    filename: string;
    data: Buffer;
    contentType: string;
  }): Promise<{ key: string; url: string }> {
    const filePath = this.resolveSafePath(params.namespace, params.filename);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, params.data);
    return {
      key: `${params.namespace}/${params.filename}`,
      url: `/api/media/${encodeURIComponent(params.namespace)}/${encodeURIComponent(params.filename)}`,
    };
  }

  public async read(namespace: string, filename: string): Promise<{ data: Buffer; contentType: string } | null> {
    const filePath = this.resolveSafePath(namespace, filename);
    if (!fs.existsSync(filePath)) return null;
    const data = fs.readFileSync(filePath);
    return {
      data,
      contentType: contentTypeFromFilename(filename),
    };
  }
}

/**
 * CloudBase COS media store hook (used when MEDIA_DRIVER=cloudbase-cos).
 */
export function createCloudBaseCosMediaStore(): MediaStore {
  throw new Error(
    'CloudBase COS media adapter requires @cloudbase/node-sdk. See skills/qqbot-dev/references/cloudbase-deploy.md.',
  );
}
