import type { StorageAdapter } from '../types.js';

/**
 * CloudBase PostgreSQL deployment hook.
 *
 * When deployed to Tencent CloudBase CloudRun (`STORAGE_DRIVER=cloudbase-pg`),
 * install `pg` (and optionally `@cloudbase/node-sdk`) and bind `CLOUDBASE_PG_URL`.
 * This placeholder documents the exact contract and fails loudly if selected
 * before the driver package is installed, so CloudRun never silently drops data
 * into ephemeral container disk.
 */
export function createCloudBasePgAdapter(_connectionString: string): StorageAdapter {
  throw new Error(
    'CloudBase PostgreSQL adapter is enabled (STORAGE_DRIVER=cloudbase-pg), please follow skills/qqbot-dev/references/cloudbase-deploy.md to install `pg` and bind CLOUDBASE_PG_URL before starting in CloudRun.',
  );
}
