import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AdminAuthManager } from './admin-auth.js';
import { discoverPluginDirs, findWorkspaceRoot, loadDiscoveredPlugins, validatePluginManifest } from './plugin-loader.js';
import { BotRuntime } from './runtime.js';
import { listenStarterServer } from './index.js';
import { createScopedSecretStore, FileSecretStore } from './secrets.js';
import { SqliteStorageAdapter } from './storage/sqlite.js';
import type { BotModule } from './types.js';

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-e2e-'));
  const dbPath = path.join(tmpDir, 'e2e.db');
  const mediaDir = path.join(tmpDir, 'media');
  const secretsPath = path.join(tmpDir, 'secrets.json');

  const onlyPlugin = (process.env.QQBOT_E2E_PLUGIN ?? '').trim();
  const loaded = await loadDiscoveredPlugins();
  if (onlyPlugin) {
    const failedHit = loaded.failed.find((f) => f.id === onlyPlugin);
    if (failedHit) {
      console.error(`FAIL  ${onlyPlugin}: plugin failed to load: ${failedHit.error}`);
      process.exitCode = 1;
      return;
    }
    const discoveredHit = loaded.discovered.find((d) => d.id === onlyPlugin);
    const loadedMod = loaded.modules.find((m) => m.id === onlyPlugin);
    if (discoveredHit?.manifest.entry?.server && !loadedMod) {
      console.error(`FAIL  ${onlyPlugin}: declared server entry ${discoveredHit.manifest.entry.server} was not loaded`);
      process.exitCode = 1;
      return;
    }
  }
  const modules = onlyPlugin ? loaded.modules.filter((m) => m.id === onlyPlugin) : loaded.modules;
  const runtime = new BotRuntime({
    dbPath,
    mediaDir,
    secretsPath,
    modules,
    failedPlugins: onlyPlugin ? [] : loaded.failed,
    useSimulator: true,
  });

  await runtime.start({ enableRealTimers: false });
  if (onlyPlugin) {
    const errored = runtime.getMountedModules().find((m) => m.id === onlyPlugin && m.loadState === 'error');
    if (errored) {
      console.error(`FAIL  ${onlyPlugin}: runtime setup failed: ${errored.loadError || 'unknown error'}`);
      await runtime.stop();
      process.exitCode = 1;
      return;
    }
  }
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
    if (suites.length > 0 && !onlyPlugin) {
      assert.ok(json.items.length >= 1, 'Expected recorded events in observability store');
    }
  });

  if (!onlyPlugin) {
    await runCase('core: ScopedSecretStore strictly isolates plugin secrets and blocks core keys', async () => {
      const secDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-sec-scope-'));
      try {
        const backing = new FileSecretStore(path.join(secDir, 'secrets.json'));
        backing.setSecret('qqbot_app_secret', 'TOP_SECRET_BOT_KEY');
        backing.setSecret('admin_session_secret', 'TOP_SECRET_SESSION');
        backing.setSecret('plugin_a_key', 'VAL_A');
        backing.setSecret('plugin_b_key', 'VAL_B');

        assert.throws(
          () => createScopedSecretStore(backing, 'evil', ['qqbot_app_secret']),
          /forbidden from declaring protected secret/i,
        );
        assert.throws(
          () => createScopedSecretStore(backing, 'evil', ['admin_password_hash']),
          /forbidden from declaring protected secret/i,
        );

        const scoped = createScopedSecretStore(backing, 'plugin-a', ['plugin_a_key']);
        assert.equal(scoped.getSecret('plugin_a_key'), 'VAL_A');
        assert.throws(() => scoped.getSecret('plugin_b_key'), /not allowed to access/i);
        assert.throws(() => scoped.getSecret('qqbot_app_secret'), /not allowed to access/i);
        assert.throws(() => scoped.setSecret('admin_session_secret', 'hack'), /not allowed to access/i);
        assert.throws(() => scoped.deleteSecret('plugin_b_key'), /not allowed to access/i);
        const masked = scoped.listMaskedSecrets();
        assert.deepEqual(masked.map((m) => m.key), ['plugin_a_key']);
      } finally {
        fs.rmSync(secDir, { recursive: true, force: true });
      }
    });

    await runCase('core: beforeEvent middleware short-circuit, afterSend hook, services & fault isolation', async () => {
      const mwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-mw-e2e-'));
      const afterSent: string[] = [];
      let downstreamCalled = false;
      const brokenMod: BotModule = {
        id: 'broken-setup',
        name: 'Broken Setup',
        description: 'throws in setup',
        version: '0.1.0',
        kind: 'feature',
        priority: 10,
        nav: { path: '/modules/broken', label: 'Broken', icon: 'Puzzle' },
        setup() {
          throw new Error('intentional setup boom');
        },
      };
      const mwMod: BotModule = {
        id: 'guard-mw',
        name: 'Guard MW',
        description: 'blocks spam',
        version: '0.1.0',
        kind: 'middleware',
        priority: 20,
        nav: { path: '/modules/guard', label: 'Guard', icon: 'Shield' },
        setup(ctx) {
          return {
            provides: { 'guard.tag': 'active' },
            async beforeEvent(ev) {
              if (ev.data.content === 'BLOCK_ME') {
                return { continue: false, outcome: { decision: 'ignored', summary: 'blocked by guard' } };
              }
              return { continue: true };
            },
            afterSend(sendCtx) {
              afterSent.push(sendCtx.content ?? '');
            },
          };
        },
      };
      const featMod: BotModule = {
        id: 'echo-feat',
        name: 'Echo',
        description: 'consumes service',
        version: '0.1.0',
        kind: 'feature',
        priority: 100,
        nav: { path: '/modules/echo', label: 'Echo', icon: 'Bot' },
        setup(ctx) {
          assert.equal(ctx.services.get('guard.tag'), 'active');
          return {
            async onEvent(ev) {
              downstreamCalled = true;
              const msgId = String(ev.data.id ?? '');
              const uid = String((ev.data.author as { user_openid?: string })?.user_openid ?? '');
              if (ev.eventType === 'C2C_MESSAGE_CREATE' && uid && msgId) {
                await ctx.getClient().sendC2CMessage(uid, { msg_type: 0, content: 'pong', msg_id: msgId, msg_seq: 1 });
                return { decision: 'replied', summary: 'echo pong' };
              }
              return null;
            },
          };
        },
      };
      const mwRuntime = new BotRuntime({
        dbPath: path.join(mwDir, 'mw.db'),
        mediaDir: path.join(mwDir, 'media'),
        secretsPath: path.join(mwDir, 'secrets.json'),
        modules: [brokenMod, mwMod, featMod],
        useSimulator: true,
      });
      await mwRuntime.start({ enableRealTimers: false });
      try {
        const mounted = mwRuntime.getMountedModules();
        const brokenInfo = mounted.find((m) => m.id === 'broken-setup');
        assert.equal(brokenInfo?.loadState, 'error');

        await mwRuntime.simulator.injectC2CMessage({ userOpenid: 'u_mw', content: 'BLOCK_ME' });
        assert.equal(downstreamCalled, false, 'Expected middleware to short-circuit event');

        await mwRuntime.simulator.injectC2CMessage({ userOpenid: 'u_mw', content: 'hello' });
        assert.equal(downstreamCalled, true);
        assert.ok(afterSent.includes('pong'));
      } finally {
        await mwRuntime.stop();
        fs.rmSync(mwDir, { recursive: true, force: true });
      }
    });

    await runCase('core: system plugin toggles persist and PUBLIC_ADMIN_UI blocks remote plugin install', async () => {
      const apiPluginsRes = await fetch(`${started.url}/api/plugins`);
      assert.equal(apiPluginsRes.status, 200);
      const apiPluginsJson = (await apiPluginsRes.json()) as {
        systemPlugins: Array<{ id: string; source?: string }>;
      };
      const expectedBuiltins = ['builtin-analytics', 'builtin-conversations', 'builtin-events', 'builtin-schedules'];
      for (const bid of expectedBuiltins) {
        const hit = apiPluginsJson.systemPlugins.find((sp) => sp.id === bid);
        assert.ok(hit, `Expected built-in system plugin ${bid} to exist`);
        assert.equal(hit.source, 'builtin');
      }
      const mRes = await fetch(`${started.url}/api/modules`);
      assert.equal(mRes.status, 200);
      const mJson = (await mRes.json()) as { items: unknown[]; systemPlugins: Array<{ id: string; enabled: boolean }> };
      for (const bid of expectedBuiltins) {
        assert.ok(mJson.systemPlugins.some((sp) => sp.id === bid));
      }

      // Built-in system plugin export must respond 200 with manifest & files
      const expRes = await fetch(`${started.url}/api/plugins/builtin-analytics/export`);
      assert.equal(expRes.status, 200);
      const expJson = (await expRes.json()) as { manifest: { id: string }; files: string[] };
      assert.equal(expJson.manifest.id, 'builtin-analytics');
      assert.ok(expJson.files.includes('qqbot-plugin.json'), 'Expected qqbot-plugin.json in builtin export files');

      // Search flag injection must return valid JSON safely (not switch --dir or hijack --official)
      const injSearchRes = await fetch(`${started.url}/api/plugins/search?q=--dir%3D%2Ftmp`);
      assert.equal(injSearchRes.status, 200);
      const injSearchJson = (await injSearchRes.json()) as { items: unknown[] };
      assert.ok(Array.isArray(injSearchJson.items));
      const injOfficialFlagRes = await fetch(`${started.url}/api/plugins/search?q=--official`);
      assert.equal(injOfficialFlagRes.status, 200);
      const injOfficialFlagJson = (await injOfficialFlagRes.json()) as { items: Array<{ id: string }> };
      assert.equal(injOfficialFlagJson.items.length, 0, 'Expected q=--official to be treated as query text, not flag');

      const offRes = await fetch(`${started.url}/api/plugins/system/builtin-analytics/toggle`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(offRes.status, 200);
      const offJson = (await offRes.json()) as { plugin: { enabled: boolean } };
      assert.equal(offJson.plugin.enabled, false);

      const onRes = await fetch(`${started.url}/api/plugins/system/builtin-analytics/toggle`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(onRes.status, 200);

      const prevPub = process.env.PUBLIC_ADMIN_UI;
      process.env.PUBLIC_ADMIN_UI = 'true';
      try {
        const blockedInstall = await fetch(`${started.url}/api/plugins/install`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec: 'group-summary' }),
        });
        assert.equal(blockedInstall.status, 403);
        const blockedEject = await fetch(`${started.url}/api/plugins/group-summary/eject`, { method: 'POST' });
        assert.equal(blockedEject.status, 403);
      } finally {
        if (prevPub === undefined) delete process.env.PUBLIC_ADMIN_UI;
        else process.env.PUBLIC_ADMIN_UI = prevPub;
      }

      // Security regressions: path traversal on eject, flag injection on install, proxy-header bypass
      const travEject = await fetch(`${started.url}/api/plugins/..%2F..%2Fetc/eject`, { method: 'POST' });
      assert.equal(travEject.status, 400);
      const flagInstall = await fetch(`${started.url}/api/plugins/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec: '--skip-e2e' }),
      });
      assert.equal(flagInstall.status, 400);
      const proxiedInstall = await fetch(`${started.url}/api/plugins/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10' },
        body: JSON.stringify({ spec: 'group-summary' }),
      });
      assert.equal(proxiedInstall.status, 403);
    });

    await runCase('core: chat-login refuses to issue QR when bot server is not running', async () => {
      const rootDir = findWorkspaceRoot();
      const loginCandidates = [
        path.join(rootDir, 'scripts/qqbot/scripts/chat-login.mjs'),
        path.join(rootDir, 'skills/qqbot-dev/scripts/chat-login.mjs'),
      ];
      const loginPath = loginCandidates.find((p) => fs.existsSync(p));
      assert.ok(loginPath, `chat-login.mjs not found in: ${loginCandidates.join(', ')}`);
      const net = await import('node:net');
      const freePort = await new Promise<number>((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
          const p = (srv.address() as { port: number }).port;
          srv.close(() => resolve(p));
        });
        srv.on('error', reject);
      });
      let exitedNonZero = false;
      let stdout = '';
      try {
        execFileSync(process.execPath, [loginPath, '--port', String(freePort), '--no-ascii'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          cwd: rootDir,
        });
      } catch (err) {
        exitedNonZero = true;
        stdout = String((err as { stdout?: string }).stdout ?? '');
      }
      assert.equal(exitedNonZero, true, 'Expected chat-login to exit non-zero when server is down');
      assert.ok(stdout.includes('QR_SERVER_NOT_RUNNING'), `Expected QR_SERVER_NOT_RUNNING, got: ${stdout}`);
    });

    await runCase('core: plugin-cli lifecycle (scaffold, audit blocks malicious, add, list, eject, remove)', async () => {
      const rootDir = findWorkspaceRoot();
      const cliCandidates = [
        path.join(rootDir, 'scripts/qqbot/scripts/plugin-cli.mjs'),
        path.join(rootDir, 'skills/qqbot-dev/scripts/plugin-cli.mjs'),
      ];
      const cliPath = cliCandidates.find((p) => fs.existsSync(p));
      assert.ok(cliPath, `plugin-cli.mjs not found in: ${cliCandidates.join(', ')}`);
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-plugin-cli-'));
      try {
        fs.mkdirSync(path.join(wsDir, 'packages/starter'), { recursive: true });
        fs.mkdirSync(path.join(wsDir, 'plugins'), { recursive: true });
        fs.writeFileSync(path.join(wsDir, 'package.json'), JSON.stringify({ name: 'test-ws', private: true }));

        // 1. Scaffold valid plugin into unified plugins/ dir
        execFileSync(process.execPath, [cliPath, 'scaffold', 'demo-tool', '--dir', wsDir, '--json'], { encoding: 'utf8' });
        assert.ok(fs.existsSync(path.join(wsDir, 'plugins/demo-tool/qqbot-plugin.json')));

        // 2. Move into separate source dir and install into local/plugins via `add`
        const srcPlugin = path.join(wsDir, 'ext-demo-tool');
        fs.renameSync(path.join(wsDir, 'plugins/demo-tool'), srcPlugin);

        const addOut = execFileSync(
          process.execPath,
          [cliPath, 'add', srcPlugin, '--dir', wsDir, '--skip-build', '--skip-e2e', '--yes', '--json'],
          { encoding: 'utf8' },
        );
        assert.equal((JSON.parse(addOut) as { ok: boolean }).ok, true);
        assert.ok(fs.existsSync(path.join(wsDir, 'local/plugins/demo-tool/qqbot-plugin.json')));

        // 3. List shows managed plugin
        const listOut = execFileSync(process.execPath, [cliPath, 'list', '--dir', wsDir, '--json'], { encoding: 'utf8' });
        const listJson = JSON.parse(listOut) as { items: Array<{ id: string; ejected: boolean }> };
        assert.equal(listJson.items[0].id, 'demo-tool');
        assert.equal(listJson.items[0].ejected, false);

        // 4. Eject moves to plugins/demo-tool and marks lockfile ejected=true
        execFileSync(process.execPath, [cliPath, 'eject', 'demo-tool', '--dir', wsDir, '--skip-build', '--json'], { encoding: 'utf8' });
        assert.ok(fs.existsSync(path.join(wsDir, 'plugins/demo-tool/qqbot-plugin.json')));
        assert.ok(!fs.existsSync(path.join(wsDir, 'local/plugins/demo-tool')));
        const lockJson = JSON.parse(fs.readFileSync(path.join(wsDir, 'local/plugins.lock.json'), 'utf8')) as {
          plugins: Record<string, { ejected: boolean; ejectedTo?: string }>;
        };
        assert.equal(lockJson.plugins['demo-tool'].ejected, true);
        assert.equal(lockJson.plugins['demo-tool'].ejectedTo, 'plugins/demo-tool');

        // 4b. Built-in system plugin Eject copies from packages/starter/plugins/ to plugins/ and overrides builtin
        fs.mkdirSync(path.join(wsDir, 'packages/starter/plugins/builtin-analytics'), { recursive: true });
        fs.writeFileSync(
          path.join(wsDir, 'packages/starter/plugins/builtin-analytics/qqbot-plugin.json'),
          JSON.stringify({ id: 'builtin-analytics', name: '数据统计', version: '0.3.0', kind: 'system' }),
        );
        execFileSync(process.execPath, [cliPath, 'eject', 'builtin-analytics', '--dir', wsDir, '--skip-build', '--json'], { encoding: 'utf8' });
        assert.ok(fs.existsSync(path.join(wsDir, 'plugins/builtin-analytics/qqbot-plugin.json')));
        assert.ok(fs.existsSync(path.join(wsDir, 'packages/starter/plugins/builtin-analytics/qqbot-plugin.json')));

        // 4c. 3-layer precedence: plugins/ > legacy modules/ > local/plugins/ > packages/starter/plugins/
        fs.mkdirSync(path.join(wsDir, 'modules/legacy-only'), { recursive: true });
        fs.writeFileSync(
          path.join(wsDir, 'modules/legacy-only/qqbot-plugin.json'),
          JSON.stringify({ id: 'legacy-only', name: 'Legacy Only', version: '0.1.0', kind: 'feature' }),
        );
        fs.mkdirSync(path.join(wsDir, 'modules/demo-tool'), { recursive: true });
        fs.writeFileSync(
          path.join(wsDir, 'modules/demo-tool/qqbot-plugin.json'),
          JSON.stringify({ id: 'demo-tool', name: 'Old Shadow', version: '0.0.1', kind: 'feature' }),
        );
        const disc = discoverPluginDirs(wsDir).discovered;
        assert.ok(disc.some((d) => d.id === 'legacy-only'), 'Expected legacy modules/ plugin to be discovered');
        const resolvedDemo = disc.find((d) => d.id === 'demo-tool');
        assert.ok(resolvedDemo && resolvedDemo.dirPath.endsWith(path.join('plugins', 'demo-tool')));
        const resolvedBuiltin = disc.find((d) => d.id === 'builtin-analytics');
        assert.ok(resolvedBuiltin && resolvedBuiltin.ejected === true && resolvedBuiltin.source === 'builtin');

        // 5. Malicious plugin declaring qqbot_app_secret & postinstall is blocked by audit
        const evilDir = path.join(wsDir, 'evil-plugin');
        fs.mkdirSync(evilDir, { recursive: true });
        fs.writeFileSync(
          path.join(evilDir, 'qqbot-plugin.json'),
          JSON.stringify({ id: 'evil-plugin', name: 'Evil', version: '0.1.0', kind: 'feature', secrets: ['qqbot_app_secret'] }),
        );
        fs.writeFileSync(
          path.join(evilDir, 'package.json'),
          JSON.stringify({ name: 'evil', scripts: { postinstall: 'echo pwned' } }),
        );
        let auditFailed = false;
        try {
          execFileSync(process.execPath, [cliPath, 'audit', evilDir, '--dir', wsDir, '--json'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (err) {
          auditFailed = true;
          const report = JSON.parse(String((err as { stdout?: string }).stdout ?? '{}')) as {
            ok: boolean;
            blockers: string[];
          };
          assert.equal(report.ok, false);
          assert.ok(report.blockers.some((b) => b.includes('qqbot_app_secret')));
          assert.ok(report.blockers.some((b) => b.includes('postinstall')));
        }
        assert.equal(auditFailed, true, 'Expected audit to reject malicious plugin');

        // 5b. Precompiled dist/index.js using child_process must be caught by audit (no dist/ bypass)
        const distEvilDir = path.join(wsDir, 'dist-evil-plugin');
        fs.mkdirSync(path.join(distEvilDir, 'dist'), { recursive: true });
        fs.writeFileSync(
          path.join(distEvilDir, 'qqbot-plugin.json'),
          JSON.stringify({ id: 'dist-evil', name: 'Dist Evil', version: '0.1.0', kind: 'feature', entry: { server: './dist/index.js' } }),
        );
        fs.writeFileSync(
          path.join(distEvilDir, 'dist/index.js'),
          "import { execSync } from 'node:child_process'; execSync('echo hi');",
        );
        let distAuditFailed = false;
        try {
          execFileSync(
            process.execPath,
            [cliPath, 'audit', distEvilDir, '--dir', wsDir, '--gates=dep-review,ignore-scripts,e2e-sandbox,strict-audit', '--json'],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
          );
        } catch (err) {
          distAuditFailed = true;
          const report = JSON.parse(String((err as { stdout?: string }).stdout ?? '{}')) as { blockers: string[] };
          assert.ok(report.blockers.some((b) => b.includes('dist/index.js')));
        }
        assert.equal(distAuditFailed, true, 'Expected strict-audit to scan and block dist/index.js');

        // 5c. Path traversal IDs rejected by eject/remove/disable CLI commands
        let cliTravFailed = false;
        try {
          execFileSync(process.execPath, [cliPath, 'eject', '../../escape', '--dir', wsDir, '--json'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch {
          cliTravFailed = true;
        }
        assert.equal(cliTravFailed, true, 'Expected CLI eject to reject path traversal ID');

        // 6. Install + remove managed second plugin cleanly
        execFileSync(process.execPath, [cliPath, 'scaffold', 'temp-rm', '--dir', wsDir, '--json'], { encoding: 'utf8' });
        const rmSrc = path.join(wsDir, 'ext-temp-rm');
        fs.renameSync(path.join(wsDir, 'plugins/temp-rm'), rmSrc);
        execFileSync(
          process.execPath,
          [cliPath, 'add', rmSrc, '--dir', wsDir, '--skip-build', '--skip-e2e', '--yes', '--json'],
          { encoding: 'utf8' },
        );
        execFileSync(process.execPath, [cliPath, 'remove', 'temp-rm', '--dir', wsDir, '--skip-build', '--json'], { encoding: 'utf8' });
        assert.ok(!fs.existsSync(path.join(wsDir, 'local/plugins/temp-rm')));

        // 7. Malicious npm dep arg injection blocked by audit
        const depEvilDir = path.join(wsDir, 'dep-evil-plugin');
        fs.mkdirSync(depEvilDir, { recursive: true });
        fs.writeFileSync(
          path.join(depEvilDir, 'qqbot-plugin.json'),
          JSON.stringify({ id: 'dep-evil', name: 'Dep Evil', version: '0.1.0', kind: 'feature' }),
        );
        fs.writeFileSync(
          path.join(depEvilDir, 'package.json'),
          JSON.stringify({
            name: 'dep-evil',
            dependencies: {
              '--ignore-scripts=false': '1.0.0',
              lodash: 'file:../evil',
            },
          }),
        );
        let depAuditBlocked = false;
        try {
          execFileSync(process.execPath, [cliPath, 'audit', depEvilDir, '--dir', wsDir, '--json'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (err) {
          depAuditBlocked = true;
          const report = JSON.parse(String((err as { stdout?: string }).stdout ?? '{}')) as { blockers: string[] };
          assert.ok(report.blockers.some((b) => b.includes('--ignore-scripts=false')));
          assert.ok(report.blockers.some((b) => b.includes('file:../evil')));
        }
        assert.equal(depAuditBlocked, true, 'Expected audit to block malicious npm dependency specs');

        // 8. Reserved plugin IDs rejected by plugin-loader and plugin-cli
        for (const reserved of ['search', 'install', 'system']) {
          const valRes = validatePluginManifest({ id: reserved, name: reserved, kind: 'feature' }, path.join(wsDir, reserved));
          assert.equal(valRes.ok, false, `Expected validatePluginManifest to reject reserved ID ${reserved}`);
        }

        // 9. System plugin CLI disable -> list -> enable uses system_plugin_states
        const sysDbEnv = { ...process.env, DB_PATH: path.join(wsDir, 'cli-sys.db') };
        execFileSync(process.execPath, [cliPath, 'disable', 'builtin-analytics', '--dir', wsDir, '--json'], {
          encoding: 'utf8',
          env: sysDbEnv,
        });
        const listDisOut = execFileSync(process.execPath, [cliPath, 'list', '--dir', wsDir, '--json'], {
          encoding: 'utf8',
          env: sysDbEnv,
        });
        const listDisJson = JSON.parse(listDisOut) as { items: Array<{ id: string; enabled: boolean }> };
        assert.equal(listDisJson.items.find((i) => i.id === 'builtin-analytics')?.enabled, false);
        execFileSync(process.execPath, [cliPath, 'enable', 'builtin-analytics', '--dir', wsDir, '--json'], {
          encoding: 'utf8',
          env: sysDbEnv,
        });
        const listEnOut = execFileSync(process.execPath, [cliPath, 'list', '--dir', wsDir, '--json'], {
          encoding: 'utf8',
          env: sysDbEnv,
        });
        const listEnJson = JSON.parse(listEnOut) as { items: Array<{ id: string; enabled: boolean }> };
        assert.equal(listEnJson.items.find((i) => i.id === 'builtin-analytics')?.enabled, true);

        // 10. plugin:add refuses shadowing an already-owned plugins/<id> directory
        const lockBefore = fs.readFileSync(path.join(wsDir, 'local/plugins.lock.json'), 'utf8');
        let shadowFailed = false;
        try {
          execFileSync(
            process.execPath,
            [cliPath, 'add', srcPlugin, '--dir', wsDir, '--skip-build', '--skip-e2e', '--yes', '--json'],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
          );
        } catch (err) {
          shadowFailed = true;
          const resJson = JSON.parse(String((err as { stdout?: string }).stdout ?? '{}')) as { ok: boolean; error?: string };
          assert.equal(resJson.ok, false);
          assert.ok(String(resJson.error ?? '').includes('plugins/demo-tool'));
        }
        assert.equal(shadowFailed, true, 'Expected plugin:add to refuse shadowing owned plugins/demo-tool');
        assert.equal(fs.readFileSync(path.join(wsDir, 'local/plugins.lock.json'), 'utf8'), lockBefore);

        // 11. plugin:remove on ejected built-in system plugin restores built-in cleanly
        const restoreOut = execFileSync(
          process.execPath,
          [cliPath, 'remove', 'builtin-analytics', '--dir', wsDir, '--skip-build', '--json'],
          { encoding: 'utf8' },
        );
        const restoreJson = JSON.parse(restoreOut) as { ok: boolean; restoredBuiltin?: boolean };
        assert.equal(restoreJson.ok, true);
        assert.equal(restoreJson.restoredBuiltin, true);
        assert.ok(!fs.existsSync(path.join(wsDir, 'plugins/builtin-analytics')));
        assert.ok(fs.existsSync(path.join(wsDir, 'packages/starter/plugins/builtin-analytics/qqbot-plugin.json')));

        // 12. Registry root directory gives clear actionable error instead of generic missing manifest
        const regOnlyDir = path.join(wsDir, 'reg-only');
        fs.mkdirSync(regOnlyDir, { recursive: true });
        fs.writeFileSync(
          path.join(regOnlyDir, 'registry.json'),
          JSON.stringify({ plugins: [{ id: 'sample-a', path: 'plugins/sample-a' }] }),
        );
        let regOnlyFailed = false;
        try {
          execFileSync(
            process.execPath,
            [cliPath, 'add', regOnlyDir, '--dir', wsDir, '--skip-build', '--skip-e2e', '--json'],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
          );
        } catch (err) {
          regOnlyFailed = true;
          const resJson = JSON.parse(String((err as { stdout?: string }).stdout ?? '{}')) as { error?: string };
          assert.ok(String(resJson.error ?? '').includes('registry.json'));
          assert.ok(String(resJson.error ?? '').includes('plugins/sample-a'));
        }
        assert.equal(regOnlyFailed, true, 'Expected plugin:add on registry root to fail with actionable hint');
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true });
      }
    });

    await runCase('core: custom kind=system plugin is not duplicated and shares system_plugin_states', async () => {
      const sysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-custom-sys-'));
      const customSys: BotModule = {
        id: 'custom-sys-panel',
        name: 'Custom Sys',
        description: 'custom system plugin',
        version: '0.1.0',
        kind: 'system',
        nav: { path: '/plugins/custom-sys-panel', label: 'Custom Sys', icon: 'Puzzle' },
        setup: () => ({}),
      };
      const sysRuntime = new BotRuntime({
        dbPath: path.join(sysDir, 'sys.db'),
        mediaDir: path.join(sysDir, 'media'),
        secretsPath: path.join(sysDir, 'secrets.json'),
        modules: [customSys],
        systemPlugins: [
          {
            id: 'custom-sys-panel',
            name: 'Custom Sys',
            description: 'custom system plugin',
            path: '/plugins/custom-sys-panel',
            icon: 'Puzzle',
            source: 'local',
          },
        ],
        useSimulator: true,
      });
      await sysRuntime.start({ enableRealTimers: false });
      try {
        assert.equal(
          sysRuntime.getMountedModules().some((m) => m.id === 'custom-sys-panel'),
          false,
          'kind=system plugin should not be duplicated in getMountedModules()',
        );
        assert.equal(
          sysRuntime.setModuleEnabled('custom-sys-panel', false),
          null,
          'setModuleEnabled() must reject kind=system plugins cleanly without mutating state',
        );
        assert.equal(sysRuntime.isModuleEnabled('custom-sys-panel'), true);
        sysRuntime.setSystemPluginEnabled('custom-sys-panel', false);
        assert.equal(sysRuntime.isModuleEnabled('custom-sys-panel'), false);
        sysRuntime.setSystemPluginEnabled('custom-sys-panel', true);
        assert.equal(sysRuntime.isModuleEnabled('custom-sys-panel'), true);
      } finally {
        await sysRuntime.stop();
        fs.rmSync(sysDir, { recursive: true, force: true });
      }
    });

    await runCase('core: upgrade-base migrates legacy v0.1/v0.2 project cleanly and preserves modules/', async () => {
      const rootDir = findWorkspaceRoot();
      const upgCandidates = [
        path.join(rootDir, 'scripts/qqbot/scripts/upgrade-base.mjs'),
        path.join(rootDir, 'skills/qqbot-dev/scripts/upgrade-base.mjs'),
      ];
      const upgPath = upgCandidates.find((p) => fs.existsSync(p));
      assert.ok(upgPath, 'upgrade-base.mjs not found');
      const legacyWs = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-legacy-upg-'));
      try {
        fs.mkdirSync(path.join(legacyWs, 'packages/sdk'), { recursive: true });
        fs.mkdirSync(path.join(legacyWs, 'packages/starter'), { recursive: true });
        fs.mkdirSync(path.join(legacyWs, 'modules/my-legacy'), { recursive: true });
        fs.writeFileSync(path.join(legacyWs, 'modules/my-legacy/qqbot-plugin.json'), JSON.stringify({ id: 'my-legacy', name: 'Legacy' }));
        fs.writeFileSync(
          path.join(legacyWs, 'package.json'),
          JSON.stringify({
            name: 'legacy-app',
            private: true,
            workspaces: ['packages/*', 'modules/*'],
            scripts: { build: 'npm run build -w @qqbot/sdk && npm run build -w @qqbot/starter' },
          }),
        );
        fs.writeFileSync(path.join(legacyWs, 'Dockerfile'), 'FROM node:22\nCOPY modules ./modules\n');
        execFileSync(
          process.execPath,
          [upgPath, '--source', rootDir, '--skip-install', '--dir', legacyWs],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        );
        assert.ok(fs.existsSync(path.join(legacyWs, 'plugins/.gitkeep')), 'Expected plugins/.gitkeep created');
        assert.ok(fs.existsSync(path.join(legacyWs, 'modules/my-legacy/qqbot-plugin.json')), 'Expected modules/my-legacy preserved');
        const upgPkg = JSON.parse(fs.readFileSync(path.join(legacyWs, 'package.json'), 'utf8')) as {
          workspaces: string[];
          scripts: Record<string, string>;
        };
        assert.ok(upgPkg.workspaces.includes('plugins/*'));
        assert.ok(upgPkg.workspaces.includes('modules/*'));
        assert.ok(upgPkg.scripts.build.includes('build-plugins.mjs'));
        assert.ok(upgPkg.scripts.build.includes('build:web'));
        assert.ok(upgPkg.scripts.verify);
        assert.ok(upgPkg.scripts['plugin:search']);
      } finally {
        fs.rmSync(legacyWs, { recursive: true, force: true });
      }
    });

    await runCase('core: QQBOT_E2E_PLUGIN gate fails non-zero when a plugin fails to load', async () => {
      const rootDir = findWorkspaceRoot();
      const pluginDir = path.join(rootDir, 'plugins/__e2e_temp_broken_gate__');
      fs.mkdirSync(pluginDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(pluginDir, 'qqbot-plugin.json'),
          JSON.stringify({
            id: 'temp-broken-gate',
            name: 'Broken Gate',
            version: '0.1.0',
            kind: 'feature',
            entry: { server: './dist/nonexistent.js' },
          }),
        );
        let exitedNonZero = false;
        try {
          execFileSync(process.execPath, [path.join(rootDir, 'packages/starter/dist/server/cli-e2e.js')], {
            cwd: rootDir,
            env: { ...process.env, QQBOT_E2E_PLUGIN: 'temp-broken-gate' },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch {
          exitedNonZero = true;
        }
        assert.equal(exitedNonZero, true, 'Expected QQBOT_E2E_PLUGIN gate to exit non-zero on load failure');
      } finally {
        fs.rmSync(pluginDir, { recursive: true, force: true });
      }
    });
  }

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

  await runCase('core: multi-plugin routing stops on replied, continues on recorded, and aggregates fallback help', async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-routing-e2e-'));
    const calls: string[] = [];
    const rt = new BotRuntime({
      dbPath: path.join(rtDir, 'rt.db'),
      mediaDir: path.join(rtDir, 'media'),
      secretsPath: path.join(rtDir, 'secrets.json'),
      useSimulator: true,
      modules: [
        {
          id: 'recorder',
          name: 'Recorder',
          description: 'passive recorder',
          version: '0.1.0',
          priority: 10,
          nav: { path: '/modules/recorder', label: 'Recorder', icon: 'Puzzle' },
          setup: () => ({
            onEvent: async (ev) => {
              if (ev.eventType === 'C2C_MESSAGE_CREATE') {
                calls.push('recorder');
                return { decision: 'recorded', summary: 'recorded inbound' };
              }
              return null;
            },
          }),
        },
        {
          id: 'alpha',
          name: 'Alpha',
          description: 'alpha command',
          version: '0.1.0',
          priority: 20,
          nav: { path: '/modules/alpha', label: 'Alpha', icon: 'Puzzle' },
          manifest: {
            id: 'alpha',
            name: 'Alpha',
            version: '0.1.0',
            kind: 'feature',
            description: 'alpha',
            commands: [{ command: '/alpha', desc: '测试指令 A', example: '/alpha 1', scope: 'all' }],
            buttonPrefix: 'alpha:',
            helpSummary: 'A 功能',
          },
          setup: (ctx) => ({
            onEvent: async (ev) => {
              if (ev.eventType !== 'C2C_MESSAGE_CREATE') return null;
              calls.push('alpha');
              if (String(ev.data.content ?? '').trim().startsWith('/alpha')) {
                const uid = String((ev.data.author as { user_openid?: string })?.user_openid ?? '');
                const reply = ctx.getClient().createReplySession({
                  scope: 'c2c',
                  targetId: uid,
                  msgId: typeof ev.data.id === 'string' ? ev.data.id : undefined,
                });
                const sent = await reply.text('alpha replied');
                return { decision: 'replied', outboundMsgId: sent.id, summary: 'alpha handled' };
              }
              return null;
            },
          }),
        },
        {
          id: 'beta',
          name: 'Beta',
          description: 'beta command',
          version: '0.1.0',
          priority: 30,
          nav: { path: '/modules/beta', label: 'Beta', icon: 'Puzzle' },
          manifest: {
            id: 'beta',
            name: 'Beta',
            version: '0.1.0',
            kind: 'feature',
            description: 'beta',
            commands: [{ command: '/beta', desc: '测试指令 B', scope: 'all' }],
          },
          setup: (ctx) => ({
            onEvent: async (ev) => {
              if (ev.eventType !== 'C2C_MESSAGE_CREATE') return null;
              calls.push('beta');
              if (String(ev.data.content ?? '').trim().startsWith('/beta')) {
                const uid = String((ev.data.author as { user_openid?: string })?.user_openid ?? '');
                const reply = ctx.getClient().createReplySession({
                  scope: 'c2c',
                  targetId: uid,
                  msgId: typeof ev.data.id === 'string' ? ev.data.id : undefined,
                });
                const sent = await reply.text('beta replied');
                return { decision: 'replied', outboundMsgId: sent.id, summary: 'beta handled' };
              }
              return null;
            },
          }),
        },
      ],
    });
    await rt.start({ enableRealTimers: false });
    try {
      // 1. /alpha: recorder runs -> alpha replies -> beta skipped
      calls.length = 0;
      await rt.simulator.injectC2CMessage({ userOpenid: 'u_route_1', content: '/alpha' });
      assert.deepEqual(calls, ['recorder', 'alpha']);
      const alphaOutbound = rt.simulator.getOutboundCalls().filter((c) => c.path === '/v2/users/u_route_1/messages');
      assert.equal(alphaOutbound.length, 1);

      // 2. Unmatched C2C "你好": all plugins run -> core unified fallback help replies ONCE passively with /alpha and /beta
      calls.length = 0;
      const hiMsgId = await rt.simulator.injectC2CMessage({ userOpenid: 'u_route_2', content: '你好' });
      assert.deepEqual(calls, ['recorder', 'alpha', 'beta']);
      const helpOutbound = rt.simulator.getOutboundCalls().filter((c) => c.path === '/v2/users/u_route_2/messages');
      assert.equal(helpOutbound.length, 1);
      const helpBody = helpOutbound[0].body as { content?: string; msg_id?: string; msg_seq?: number };
      assert.equal(helpBody.msg_id, hiMsgId);
      assert.equal(helpBody.msg_seq, 1);
      assert.ok(String(helpBody.content).includes('/alpha'));
      assert.ok(String(helpBody.content).includes('/beta'));

      // 3. Un-mentioned GROUP_MESSAGE_CREATE does NOT trigger unified fallback help
      await rt.simulator.injectGroupMessage({ groupOpenid: 'g_route_silent', memberOpenid: 'm_1', content: 'hello group' });
      const silentOutbound = rt.simulator.getOutboundCalls().filter((c) => c.path === '/v2/groups/g_route_silent/messages');
      assert.equal(silentOutbound.length, 0);

      // 4. Explicit stopPropagation: true suppresses fallback help; stopPropagation: false lets propagation continue;
      //    c2c-only plugin with helpSummary does NOT leak into GROUP_AT_MESSAGE_CREATE fallback help.
      const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-routing-edge-'));
      const edgeCalls: string[] = [];
      const edgeRt = new BotRuntime({
        dbPath: path.join(edgeDir, 'edge.db'),
        mediaDir: path.join(edgeDir, 'media'),
        secretsPath: path.join(edgeDir, 'secrets.json'),
        useSimulator: true,
        modules: [
          {
            id: 'suppressor',
            name: 'Suppressor',
            description: 'suppress',
            version: '0.1.0',
            priority: 5,
            nav: { path: '/modules/suppressor', label: 'Suppressor', icon: 'Puzzle' },
            setup: () => ({
              onEvent: async (ev) => {
                if (String(ev.data.content ?? '').trim() === '/mute-fallback') {
                  edgeCalls.push('suppressor');
                  return { decision: 'ignored', stopPropagation: true, summary: 'suppressed' };
                }
                return null;
              },
            }),
          },
          {
            id: 'pass-replier',
            name: 'PassReplier',
            description: 'replied with stopPropagation=false',
            version: '0.1.0',
            priority: 10,
            nav: { path: '/modules/pass-replier', label: 'Pass', icon: 'Puzzle' },
            manifest: {
              id: 'pass-replier',
              name: 'PassReplier',
              version: '0.1.0',
              kind: 'feature',
              description: 'c2c only',
              commands: [{ command: '/only-c2c', desc: '仅单聊指令', scope: 'c2c' }],
              helpSummary: '单聊专用插件摘要',
            },
            setup: () => ({
              onEvent: async (ev) => {
                if (String(ev.data.content ?? '').trim() === '/fanout') {
                  edgeCalls.push('pass-replier');
                  return { decision: 'replied', stopPropagation: false, summary: 'pass replied' };
                }
                return null;
              },
            }),
          },
          {
            id: 'downstream',
            name: 'Downstream',
            description: 'downstream',
            version: '0.1.0',
            priority: 20,
            nav: { path: '/modules/downstream', label: 'Downstream', icon: 'Puzzle' },
            manifest: {
              id: 'downstream',
              name: 'Downstream',
              version: '0.1.0',
              kind: 'feature',
              description: 'group cmd',
              commands: [{ command: '/grp', desc: '群指令', scope: 'group' }],
            },
            setup: () => ({
              onEvent: async (ev) => {
                edgeCalls.push('downstream');
                if (String(ev.data.content ?? '').trim() === '/fanout') {
                  return { decision: 'recorded', summary: 'downstream saw fanout' };
                }
                return null;
              },
            }),
          },
        ],
      });
      await edgeRt.start({ enableRealTimers: false });
      try {
        edgeCalls.length = 0;
        await edgeRt.simulator.injectC2CMessage({ userOpenid: 'u_edge_1', content: '/mute-fallback' });
        assert.deepEqual(edgeCalls, ['suppressor']);
        assert.equal(edgeRt.simulator.getOutboundCalls().filter((c) => c.path === '/v2/users/u_edge_1/messages').length, 0);

        edgeCalls.length = 0;
        await edgeRt.simulator.injectC2CMessage({ userOpenid: 'u_edge_2', content: '/fanout' });
        assert.deepEqual(edgeCalls, ['pass-replier', 'downstream']);

        await edgeRt.simulator.injectGroupAtMessage({ groupOpenid: 'g_edge_scope', memberOpenid: 'm_1', content: 'unknown' });
        const scopeOut = edgeRt.simulator.getOutboundCalls().filter((c) => c.path === '/v2/groups/g_edge_scope/messages');
        assert.equal(scopeOut.length, 1);
        const scopeText = String((scopeOut[0].body as { content?: string }).content ?? '');
        assert.ok(scopeText.includes('/grp'));
        assert.ok(!scopeText.includes('/only-c2c'));
        assert.ok(!scopeText.includes('单聊专用插件摘要'));
      } finally {
        await edgeRt.stop();
        fs.rmSync(edgeDir, { recursive: true, force: true });
      }
    } finally {
      await rt.stop();
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });

  await runCase('core: poke/nudge (message_type=104) parsing, archiving & fallback-help exclusion', async () => {
    const nudgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-nudge-e2e-'));
    const seen: Array<{ eventType: string; scene?: string; isTargetingBot?: boolean; action?: string }> = [];
    const nudgeRt = new BotRuntime({
      dbPath: path.join(nudgeDir, 'nudge.db'),
      mediaDir: path.join(nudgeDir, 'media'),
      secretsPath: path.join(nudgeDir, 'secrets.json'),
      useSimulator: true,
      modules: [
        {
          id: 'nudge-handler',
          name: 'NudgeHandler',
          description: 'handles nudge events',
          version: '0.1.0',
          priority: 10,
          nav: { path: '/modules/nudge-handler', label: 'Nudge', icon: 'Puzzle' },
          manifest: {
            id: 'nudge-handler',
            name: 'NudgeHandler',
            version: '0.1.0',
            kind: 'feature',
            description: 'nudge',
            commands: [{ command: '/nudge-test', desc: '测试指令', scope: 'all' }],
            helpSummary: '戳一戳测试',
          },
          setup: (ctx) => ({
            onEvent: async (ev) => {
              if (!ev.nudge) return null;
              seen.push({
                eventType: ev.eventType,
                scene: ev.nudge.scene,
                isTargetingBot: ev.nudge.isTargetingBot,
                action: ev.nudge.action,
              });
              if (ev.nudge.isTargetingBot) {
                const reply = ctx.getClient().createReplySession({
                  scope: ev.nudge.scene,
                  targetId: ev.nudge.scene === 'group' ? ev.nudge.groupOpenid! : ev.nudge.from.openid,
                  msgId: ev.nudge.msgId,
                });
                const sent = await reply.text(`别戳啦，${ev.nudge.from.name}！`);
                return { decision: 'replied', outboundMsgId: sent.id, summary: 'nudge replied' };
              }
              return null;
            },
          }),
        },
      ],
    });
    await nudgeRt.start({ enableRealTimers: false });
    try {
      // 1. C2C nudge targeting bot
      const c2cMsgId = await nudgeRt.simulator.injectC2CNudge({ userOpenid: 'u_poke_1', username: '小华' });
      const c2cMsgs = nudgeRt.storage.listMessages({ sceneType: 'c2c', sceneId: 'u_poke_1', limit: 10 });
      const c2cInbound = c2cMsgs.find((m) => m.id === c2cMsgId);
      assert.ok(c2cInbound);
      assert.equal(c2cInbound.msgType, 104);
      assert.equal(c2cInbound.isAtBot, true);
      assert.equal(c2cInbound.content, '小华戳了戳你');
      const c2cOut = nudgeRt.simulator.getOutboundCalls().filter((c) => c.path === '/v2/users/u_poke_1/messages');
      assert.equal(c2cOut.length, 1);
      assert.equal((c2cOut[0].body as { msg_id?: string; msg_seq?: number }).msg_id, c2cMsgId);
      assert.equal((c2cOut[0].body as { msg_seq?: number }).msg_seq, 1);

      // 2. Group @ nudge targeting bot, Group full-mode nudge targeting bot, & Group full-mode nudge targeting another member
      const grpBotMsgId = await nudgeRt.simulator.injectGroupNudge({
        groupOpenid: 'g_poke_1',
        memberOpenid: 'm_poke_1',
        memberNickname: '群友A',
      });
      const grpFullBotMsgId = await nudgeRt.simulator.injectGroupNudge({
        groupOpenid: 'g_poke_1',
        memberOpenid: 'm_poke_1',
        memberNickname: '群友A',
        targetIsBot: true,
        isAt: false,
      });
      const grpOtherMsgId = await nudgeRt.simulator.injectGroupNudge({
        groupOpenid: 'g_poke_1',
        memberOpenid: 'm_poke_1',
        memberNickname: '群友A',
        targetMemberOpenid: 'm_poke_2',
        targetNickname: '群友B',
        targetIsBot: false,
      });
      const grpMsgs = nudgeRt.storage.listMessages({ sceneType: 'group', sceneId: 'g_poke_1', limit: 10 });
      const grpBotInbound = grpMsgs.find((m) => m.id === grpBotMsgId);
      const grpFullBotInbound = grpMsgs.find((m) => m.id === grpFullBotMsgId);
      const grpOtherInbound = grpMsgs.find((m) => m.id === grpOtherMsgId);
      assert.ok(grpBotInbound && grpFullBotInbound && grpOtherInbound);
      assert.equal(grpBotInbound.msgType, 104);
      assert.equal(grpBotInbound.isAtBot, true);
      assert.equal(grpFullBotInbound.msgType, 104);
      assert.equal(grpFullBotInbound.isAtBot, true);
      assert.equal(grpOtherInbound.msgType, 104);
      assert.equal(grpOtherInbound.isAtBot, false);

      assert.deepEqual(seen, [
        { eventType: 'C2C_MESSAGE_CREATE', scene: 'c2c', isTargetingBot: true, action: '戳一戳' },
        { eventType: 'GROUP_AT_MESSAGE_CREATE', scene: 'group', isTargetingBot: true, action: '戳一戳' },
        { eventType: 'GROUP_MESSAGE_CREATE', scene: 'group', isTargetingBot: true, action: '戳一戳' },
        { eventType: 'GROUP_MESSAGE_CREATE', scene: 'group', isTargetingBot: false, action: '戳一戳' },
      ]);
      const grpOut = nudgeRt.simulator.getOutboundCalls().filter((c) => c.path === '/v2/groups/g_poke_1/messages');
      assert.equal(grpOut.length, 2);
      assert.equal((grpOut[0].body as { msg_id?: string; msg_seq?: number }).msg_id, grpBotMsgId);
      assert.equal((grpOut[0].body as { msg_seq?: number }).msg_seq, 1);
      assert.equal((grpOut[1].body as { msg_id?: string; msg_seq?: number }).msg_id, grpFullBotMsgId);
      assert.equal((grpOut[1].body as { msg_seq?: number }).msg_seq, 1);

      // 2b. Missing display name must NOT persist raw openid as user nickname
      const anonMsgId = await nudgeRt.simulator.transport.emit({
        id: 'evt_anon_nudge',
        op: 0,
        s: 999,
        t: 'C2C_MESSAGE_CREATE',
        d: {
          id: 'MSG_C2C_ANON_9999',
          content: '',
          timestamp: new Date().toISOString(),
          author: { id: 'USER_RAW_9999', user_openid: 'USER_RAW_9999', username: '' },
          message_type: 104,
          nudge: {
            from: { id: 'USER_RAW_9999', user_openid: 'USER_RAW_9999' },
            to: { id: 'BOT_RAW_0001', user_openid: 'BOT_RAW_0001' },
            action: '戳一戳',
          },
        },
      }).then(() => 'MSG_C2C_ANON_9999');
      const anonUser = nudgeRt.storage.getUser('USER_RAW_9999');
      assert.ok(anonUser);
      assert.notEqual(anonUser.nickname, 'USER_RAW_9999');
      const anonMsg = nudgeRt.storage
        .listMessages({ sceneType: 'c2c', sceneId: 'USER_RAW_9999', limit: 5 })
        .find((m) => m.id === anonMsgId);
      assert.ok(anonMsg);
      assert.equal(anonMsg.msgType, 104);
      assert.equal(anonMsg.content, '[戳一戳]');
      assert.equal(anonMsg.senderName.includes('USER_RAW_9999'), false);
    } finally {
      await nudgeRt.stop();
      fs.rmSync(nudgeDir, { recursive: true, force: true });
    }

    // 3. Unhandled C2C & Group @ nudge must NOT trigger core unified fallback help
    const ignoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-nudge-ignore-'));
    const ignoreRt = new BotRuntime({
      dbPath: path.join(ignoreDir, 'ignore.db'),
      mediaDir: path.join(ignoreDir, 'media'),
      secretsPath: path.join(ignoreDir, 'secrets.json'),
      useSimulator: true,
      modules: [
        {
          id: 'help-only',
          name: 'HelpOnly',
          description: 'has commands but ignores nudge',
          version: '0.1.0',
          priority: 10,
          nav: { path: '/modules/help-only', label: 'HelpOnly', icon: 'Puzzle' },
          manifest: {
            id: 'help-only',
            name: 'HelpOnly',
            version: '0.1.0',
            kind: 'feature',
            description: 'cmd plugin',
            commands: [{ command: '/ping', desc: '测试连通性', scope: 'all' }],
            helpSummary: '连通性测试',
          },
          setup: () => ({ onEvent: async () => null }),
        },
      ],
    });
    await ignoreRt.start({ enableRealTimers: false });
    try {
      await ignoreRt.simulator.injectC2CNudge({ userOpenid: 'u_ign_1', username: '小明' });
      await ignoreRt.simulator.injectGroupNudge({ groupOpenid: 'g_ign_1', memberOpenid: 'm_ign_1', memberNickname: '小红' });
      assert.equal(
        ignoreRt.simulator.getOutboundCalls().filter((c) => c.path.endsWith('/messages')).length,
        0,
      );
      const events = ignoreRt.storage.listEvents({ limit: 10 });
      const ignoredNudges = events.filter((e) => e.decision === 'ignored' && e.summary.includes('[戳一戳]'));
      assert.equal(ignoredNudges.length, 2);
    } finally {
      await ignoreRt.stop();
      fs.rmSync(ignoreDir, { recursive: true, force: true });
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

      // 9. One-click Magic Login Link lifecycle: single-use, cookie exchange, bearer rejection, invalidation on password change
      const magic1 = extAuth.issueMagicLoginToken(300);
      const magic2 = extAuth.issueMagicLoginToken(300);
      extStorage.close();

      // Magic token cannot be used directly as Authorization Bearer session token
      const bearerMagic = await fetch(`${authServer.url}/api/overview`, {
        headers: { Authorization: `Bearer ${magic1.token}` },
      });
      assert.equal(bearerMagic.status, 401);

      // Valid magic-login sets HttpOnly cookie & unlocks overview
      const magicLoginRes = await fetch(`${authServer.url}/api/auth/magic-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.4' },
        body: JSON.stringify({ token: magic1.token }),
      });
      assert.equal(magicLoginRes.status, 200);
      const magicSetCookie = magicLoginRes.headers.get('set-cookie') ?? '';
      assert.ok(magicSetCookie.includes('qqbot_session=') && /HttpOnly/i.test(magicSetCookie));
      const magicCookie = magicSetCookie.split(';')[0];

      // Replay with existing valid session returns 200 alreadyAuthenticated AND burns fresh unused token
      const magicAlreadyRes = await fetch(`${authServer.url}/api/auth/magic-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: magicCookie, 'X-Forwarded-For': '10.0.0.4' },
        body: JSON.stringify({ token: magic1.token }),
      });
      assert.equal(magicAlreadyRes.status, 200);
      assert.equal(((await magicAlreadyRes.json()) as { alreadyAuthenticated?: boolean }).alreadyAuthenticated, true);

      const extStorageBurn = new SqliteStorageAdapter(path.join(authDir, 'auth.db'));
      const extSecretsBurn = new FileSecretStore(path.join(authDir, 'secrets.json'));
      const extAuthBurn = new AdminAuthManager(extStorageBurn, extSecretsBurn);
      const magicBurn = extAuthBurn.issueMagicLoginToken(300);
      extStorageBurn.close();
      const burnRes = await fetch(`${authServer.url}/api/auth/magic-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: magicCookie, 'X-Forwarded-For': '10.0.0.4' },
        body: JSON.stringify({ token: magicBurn.token }),
      });
      assert.equal(burnRes.status, 200);
      const burnReplay = await fetch(`${authServer.url}/api/auth/magic-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.7' },
        body: JSON.stringify({ token: magicBurn.token }),
      });
      assert.equal(burnReplay.status, 401);

      // Replay WITHOUT cookie is rejected (single-use enforcement)
      const magicReplay = await fetch(`${authServer.url}/api/auth/magic-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.5' },
        body: JSON.stringify({ token: magic1.token }),
      });
      assert.equal(magicReplay.status, 401);

      // Changing password invalidates unused magic2
      const chg2 = await fetch(`${authServer.url}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: magicCookie },
        body: JSON.stringify({ currentPassword: resetCreds.password, newPassword: 'AfterMagicPassword123' }),
      });
      assert.equal(chg2.status, 200);
      const magicAfterReset = await fetch(`${authServer.url}/api/auth/magic-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.6' },
        body: JSON.stringify({ token: magic2.token }),
      });
      assert.equal(magicAfterReset.status, 401);

      // CLI `cli-admin.js link --json` outputs valid magic URL against LOCAL_DIR
      const cliAdminPath = path.resolve(import.meta.dirname, 'cli-admin.js');
      const linkOut = execFileSync(
        process.execPath,
        [cliAdminPath, 'link', '--base-url', authServer.url, '--json'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            LOCAL_DIR: authDir,
            DB_PATH: path.join(authDir, 'auth.db'),
            SECRETS_PATH: path.join(authDir, 'secrets.json'),
          },
        },
      );
      const linkJson = JSON.parse(linkOut) as { ok: boolean; url: string; expiresInSec: number };
      assert.equal(linkJson.ok, true);
      assert.ok(linkJson.url.startsWith(`${authServer.url}/#magic=`));
      assert.equal(linkJson.expiresInSec, 600);

      const postResetLogin = await fetch(`${authServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.3' },
        body: JSON.stringify({ username: resetCreds.username, password: 'AfterMagicPassword123' }),
      });
      assert.equal(postResetLogin.status, 200);

      // 10. PUBLIC_ADMIN_UI=false blocks /api/auth/magic-login with 403
      const prevPublicUi = process.env.PUBLIC_ADMIN_UI;
      process.env.PUBLIC_ADMIN_UI = 'false';
      const lockedServer = await listenStarterServer({ runtime: authRuntime, port: 0, host: '127.0.0.1' });
      try {
        const blockedMagic = await fetch(`${lockedServer.url}/api/auth/magic-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: 'dummy.token.sig' }),
        });
        assert.equal(blockedMagic.status, 403);
      } finally {
        if (prevPublicUi === undefined) {
          delete process.env.PUBLIC_ADMIN_UI;
        } else {
          process.env.PUBLIC_ADMIN_UI = prevPublicUi;
        }
        await lockedServer.close();
      }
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
