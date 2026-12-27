import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AdminAuthManager } from './admin-auth.js';
import { BotRuntime } from './runtime.js';
import { listenStarterServer } from './index.js';
import { FileSecretStore } from './secrets.js';
import { SqliteStorageAdapter } from './storage/sqlite.js';
import type { BotModule } from './types.js';

async function loadModules(): Promise<BotModule[]> {
  const mod = (await import('@qqbot/module-group-summary' as string)) as { groupSummaryModule: BotModule };
  return [mod.groupSummaryModule];
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-e2e-'));
  const dbPath = path.join(tmpDir, 'e2e.db');
  const mediaDir = path.join(tmpDir, 'media');
  const secretsPath = path.join(tmpDir, 'secrets.json');

  const modules = await loadModules();
  const runtime = new BotRuntime({
    dbPath,
    mediaDir,
    secretsPath,
    modules,
    useSimulator: true,
  });

  await runtime.start({ enableRealTimers: false });
  const started = await listenStarterServer({ runtime, port: 0, host: '127.0.0.1', disableAuth: true });

  let passed = 0;
  let failed = 0;

  async function runCase(label: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
      passed += 1;
      console.log(`  PASS  ${label}`);
    } catch (err) {
      failed += 1;
      console.error(`  FAIL  ${label}`);
      console.error(`        ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
      if (err instanceof Error && 'cause' in err && err.cause) {
        console.error(`        cause: ${err.cause instanceof Error ? err.cause.stack ?? err.cause.message : String(err.cause)}`);
      }
    }
  }

  console.log(`\nRunning QQBot Headless E2E Suite (${started.url})`);

  await runCase('core: health and overview endpoints respond 200', async () => {
    const h = await fetch(`${started.url}/api/health`);
    assert.equal(h.status, 200);
    const hj = (await h.json()) as { ok: boolean; status: { mode: string } };
    assert.equal(hj.ok, true);
    assert.equal(hj.status.mode, 'mock');

    const o = await fetch(`${started.url}/api/overview`);
    assert.equal(o.status, 200);
  });

  const suites = runtime.getModuleE2ESuites();
  for (const suite of suites) {
    console.log(`\nModule: ${suite.moduleId} (${suite.moduleName})`);
    for (const testCase of suite.cases) {
      await runCase(`${suite.moduleId}: ${testCase.name}`, () =>
        testCase.run({
          simulator: runtime.simulator,
          baseUrl: started.url,
          storage: runtime.storage,
          triggerSchedule: (modId, schId) => runtime.triggerSchedule(modId, schId),
          getClient: () => runtime.getClient(),
          listEvents: (filter) => runtime.storage.listEvents(filter),
        }),
      );
    }
  }

  await runCase('core: events API exposes recorded decision chain', async () => {
    const res = await fetch(`${started.url}/api/events?limit=50`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { items: Array<{ decision: string }> };
    assert.ok(Array.isArray(json.items), 'Expected events items array');
    if (suites.length > 0) {
      assert.ok(json.items.length >= 1, 'Expected recorded events in observability store');
    }
  });

  await runCase('core: conversations sort mixed UTC and +08:00 timestamps chronologically and migrate legacy rows', async () => {
    const uid = 'u_tz_order_check';
    runtime.storage.insertMessage({
      id: 'tz_in_1',
      sceneType: 'c2c',
      sceneId: uid,
      direction: 'inbound',
      senderRole: 'user',
      senderId: uid,
      senderName: 'Tester',
      isAtBot: true,
      msgType: 0,
      content: 'hi',
      createdAt: '2026-12-27T15:53:26.588Z',
    });
    runtime.storage.insertMessage({
      id: 'tz_out_1',
      sceneType: 'c2c',
      sceneId: uid,
      direction: 'outbound',
      senderRole: 'bot',
      senderId: 'bot',
      senderName: 'QQBot 助手',
      isAtBot: false,
      msgType: 0,
      content: 'reply 1',
      createdAt: '2026-12-27T23:53:28+08:00',
    });
    runtime.storage.insertMessage({
      id: 'tz_in_2',
      sceneType: 'c2c',
      sceneId: uid,
      direction: 'inbound',
      senderRole: 'user',
      senderId: uid,
      senderName: 'Tester',
      isAtBot: true,
      msgType: 0,
      content: '茅台',
      createdAt: '2026-12-27T15:54:10.200Z',
    });
    runtime.storage.insertMessage({
      id: 'tz_out_2',
      sceneType: 'c2c',
      sceneId: uid,
      direction: 'outbound',
      senderRole: 'bot',
      senderId: 'bot',
      senderName: 'QQBot 助手',
      isAtBot: false,
      msgType: 0,
      content: 'reply 2',
      createdAt: '2026-12-27T23:54:12+08:00',
    });

    const msgRes = await fetch(`${started.url}/api/conversations/c2c/${uid}/messages`);
    assert.equal(msgRes.status, 200);
    const msgJson = (await msgRes.json()) as { items: Array<{ id: string; createdAt: string }> };
    assert.deepEqual(
      msgJson.items.map((m) => m.id),
      ['tz_in_1', 'tz_out_1', 'tz_in_2', 'tz_out_2'],
    );
    for (const m of msgJson.items) {
      assert.ok(m.createdAt.endsWith('Z'), `Expected UTC Z timestamp, got ${m.createdAt}`);
    }

    // Legacy DB migration: raw +08:00 rows inserted directly into SQLite get normalized on reopen
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-tz-legacy-'));
    try {
      const legacyDbPath = path.join(legacyDir, 'legacy.db');
      const initAdapter = new SqliteStorageAdapter(legacyDbPath);
      initAdapter.close();

      const rawDb = new DatabaseSync(legacyDbPath);
      rawDb
        .prepare(
          `INSERT INTO messages (
            id, scene_type, scene_id, direction, sender_role, sender_id, sender_name,
            is_at_bot, msg_type, content, created_at
          ) VALUES (?, 'c2c', 'u_legacy', ?, ?, ?, ?, 0, 0, ?, ?)`,
        )
        .run('leg_in_1', 'inbound', 'user', 'u_legacy', 'Legacy', 'hi', '2026-12-27T15:53:26.588Z');
      rawDb
        .prepare(
          `INSERT INTO messages (
            id, scene_type, scene_id, direction, sender_role, sender_id, sender_name,
            is_at_bot, msg_type, content, created_at
          ) VALUES (?, 'c2c', 'u_legacy', ?, ?, ?, ?, 0, 0, ?, ?)`,
        )
        .run('leg_out_1', 'outbound', 'bot', 'bot', 'QQBot 助手', 'reply', '2026-12-27T23:53:28+08:00');
      rawDb.close();

      const migratedAdapter = new SqliteStorageAdapter(legacyDbPath);
      try {
        const rows = migratedAdapter.listMessages({ sceneType: 'c2c', sceneId: 'u_legacy' });
        assert.deepEqual(rows.map((r) => r.id), ['leg_in_1', 'leg_out_1']);
        assert.equal(rows[0].createdAt, '2026-12-27T15:53:26.588Z');
        assert.equal(rows[1].createdAt, '2026-12-27T15:53:28.000Z');
      } finally {
        migratedAdapter.close();
      }
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  });

  await runCase('core: AstrBot-style admin login, cookie auth, rate limit, password change & logout', async () => {
    const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-auth-e2e-'));
    const authRuntime = new BotRuntime({
      dbPath: path.join(authDir, 'auth.db'),
      mediaDir: path.join(authDir, 'media'),
      secretsPath: path.join(authDir, 'secrets.json'),
      modules: [],
      useSimulator: true,
    });
    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = 'true';
    await authRuntime.start({ enableRealTimers: false });
    const authServer = await listenStarterServer({ runtime: authRuntime, port: 0, host: '127.0.0.1' });
    try {
      // 1. First boot generates random initial credentials
      const initCreds = authServer.initialAdminCredentials;
      assert.ok(initCreds && initCreds.username === 'admin' && initCreds.password.length === 12);

      // 2. Unauthenticated requests blocked with 401; malformed JSON -> 400; malformed cookie -> 401
      const healthRes = await fetch(`${authServer.url}/api/health`);
      assert.equal(healthRes.status, 200);
      const ovUnauth = await fetch(`${authServer.url}/api/overview`);
      assert.equal(ovUnauth.status, 401);
      const qrUnauth = await fetch(`${authServer.url}/api/auth/qr/start`, { method: 'POST' });
      assert.equal(qrUnauth.status, 401);
      const badJson = await fetch(`${authServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(badJson.status, 400);
      const badCookie = await fetch(`${authServer.url}/api/overview`, {
        headers: { Cookie: 'qqbot_session=%E0%A4%A' },
      });
      assert.equal(badCookie.status, 401);

      // 3. Brute-force rate limit (5 failures -> 6th returns 429)
      for (let i = 0; i < 5; i += 1) {
        const bad = await fetch(`${authServer.url}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.1' },
          body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
        });
        assert.equal(bad.status, 401);
      }
      const blocked = await fetch(`${authServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.1' },
        body: JSON.stringify({ username: 'admin', password: initCreds.password }),
      });
      assert.equal(blocked.status, 429);

      // 4. Valid login from fresh IP returns HttpOnly session cookie
      const loginRes = await fetch(`${authServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.2' },
        body: JSON.stringify({ username: initCreds.username, password: initCreds.password }),
      });
      assert.equal(loginRes.status, 200);
      const setCookie = loginRes.headers.get('set-cookie') ?? '';
      assert.ok(setCookie.includes('qqbot_session=') && /HttpOnly/i.test(setCookie));
      const oldCookie = setCookie.split(';')[0];

      // 5. Authenticated request succeeds
      const ovAuth = await fetch(`${authServer.url}/api/overview`, {
        headers: { Cookie: oldCookie },
      });
      assert.equal(ovAuth.status, 200);

      // 6. Change password invalidates old session cookie & issues fresh one
      const chgRes = await fetch(`${authServer.url}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: oldCookie },
        body: JSON.stringify({ currentPassword: initCreds.password, newPassword: 'NewStrongPassword123' }),
      });
      assert.equal(chgRes.status, 200);
      const newCookie = (chgRes.headers.get('set-cookie') ?? '').split(';')[0];
      assert.ok(newCookie.startsWith('qqbot_session='));

      const ovOld = await fetch(`${authServer.url}/api/overview`, { headers: { Cookie: oldCookie } });
      assert.equal(ovOld.status, 401);
      const ovNew = await fetch(`${authServer.url}/api/overview`, { headers: { Cookie: newCookie } });
      assert.equal(ovNew.status, 200);

      // 7. Logout clears cookie
      const logoutRes = await fetch(`${authServer.url}/api/auth/logout`, { method: 'POST' });
      assert.equal(logoutRes.status, 200);
      assert.ok((logoutRes.headers.get('set-cookie') ?? '').includes('Max-Age=0'));

      // 8. External CLI resetPassword takes effect on running server (FileSecretStore live reload)
      await new Promise((r) => setTimeout(r, 20));
      const extStorage = new SqliteStorageAdapter(path.join(authDir, 'auth.db'));
      const extSecrets = new FileSecretStore(path.join(authDir, 'secrets.json'));
      const extAuth = new AdminAuthManager(extStorage, extSecrets);
      const resetCreds = extAuth.resetPassword({ password: 'CliResetPassword99' });
      extStorage.close();
      const postResetLogin = await fetch(`${authServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.3' },
        body: JSON.stringify({ username: resetCreds.username, password: resetCreds.password }),
      });
      assert.equal(postResetLogin.status, 200);
    } finally {
      if (prevTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
      await authServer.close();
      await authRuntime.stop();
      fs.rmSync(authDir, { recursive: true, force: true });
    }
  });

  await started.close();
  await runtime.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(`\nE2E Summary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[e2e] fatal:', err);
  process.exit(1);
});
