import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PortlessManager, findRuntime, appEnvironment, projectVersion, probe } from './manager.mjs';
const exec = promisify(execFile);

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

const serverCode = `console.log('app-node=' + process.version); require('http').createServer((q,s)=>s.end(process.version)).listen(Number(process.env.PORT), process.env.HOST);`;

await test('environment excludes sharing/bypass while retaining project PATH', () => {
  const env = appEnvironment({ PATH: '/project-node/bin', PORTLESS: '0', PORTLESS_FUNNEL: '1', PORTLESS_NGROK: '1', PORTLESS_TAILSCALE: '1', PORTLESS_LAN: '1', PORTLESS_APP_PORT: '3000' });
  assert.equal(env.PATH, '/project-node/bin');
  assert.equal(env.PORTLESS, undefined);
  assert.equal(env.PORTLESS_FUNNEL, undefined);
  assert.equal(env.PORTLESS_NGROK, undefined);
  assert.equal(env.PORTLESS_TAILSCALE, undefined);
  assert.equal(env.PORTLESS_LAN, undefined);
  assert.equal(env.PORTLESS_APP_PORT, undefined);
  assert.equal(env.PORTLESS_SYNC_HOSTS, '0');
});

await test('real Homebrew CLI integration with isolated unprivileged HTTP proxy', { timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pi-portless-test-'));
  const runtime = findRuntime();
  const port = await freePort();
  const env = { ...process.env, PORTLESS_STATE_DIR: join(root, 'proxy'), PORTLESS_PORT: String(port), PORTLESS_HTTPS: '0', PORTLESS_SYNC_HOSTS: '0', PORTLESS_FUNNEL: '0', PORTLESS_TAILSCALE: '0', PORTLESS_NGROK: '0', PORTLESS_LAN: '0' };
  const managers = [];
  const manager = () => {
    const instance = new PortlessManager({ runtime, env, logDir: join(root, 'logs') });
    managers.push(instance);
    return instance;
  };
  const cli = args => exec(runtime.node, [runtime.cli, ...args], { env, timeout: 15000 });
  let proxyStarted = false;
  try {
    const repo = join(root, 'repo');
    await mkdir(repo);
    await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'test-app', scripts: { dev: `node -e ${JSON.stringify(serverCode)}` } }));
    await writeFile(join(repo, '.node-version'), '24\n');
    await exec('git', ['init', '-b', 'main', repo]);
    await exec('git', ['-C', repo, 'add', '.']);
    await exec('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture']);

    await t.test('missing proxy fails without starting one', async () => {
      const instance = manager();
      await assert.rejects(instance.start({ cwd: repo, name: 'test-app' }), /proxy is not running/);
      assert.equal(instance.apps.size, 0);
      assert.equal((await probe(`http://test-app.localhost:${port}`)).proxy, false);
    });

    await cli(['proxy', 'start', '--no-tls', '-p', String(port)]);
    proxyStarted = true;
    assert.equal((await probe(`http://test-app.localhost:${port}`)).proxy, true);
    const first = manager();
    let main;
    await t.test('default package script uses fnm Node, returns verified URL and private logs', async () => {
      main = await first.start({ cwd: repo, name: 'test-app', waitSeconds: 10 });
      assert.equal(main.ready, true);
      assert.equal(main.url, `http://test-app.localhost:${port}`);
      assert.equal(main.httpStatus, 200);
      assert.match(first.logs(main.id).tail, /app-node=v24\./);
      assert.equal((await stat(main.logPath)).mode & 0o777, 0o600);
      assert.match((await first.status(repo)).routes, /test-app/);
    });

    await t.test('same-runtime duplicates and cross-runtime route conflicts do not take over', async () => {
      await assert.rejects(first.start({ cwd: repo, name: 'test-app' }), /Already managed/);
      const second = manager();
      await assert.rejects(second.start({ cwd: repo, name: 'test-app', waitSeconds: 5 }), /already|registered|conflict|in use/i);
      await assert.rejects(second.stop(main.id), /Only this Pi session/);
      assert.equal((await probe(main.url)).status, 200);
      assert.equal(first.logs(main.id).running, true);
    });

    await t.test('linked worktree gets branch prefix and independent server', async () => {
      const worktree = join(root, 'worktree');
      await exec('git', ['-C', repo, 'worktree', 'add', '-b', 'fix-ui', worktree]);
      const second = manager();
      const linked = await second.start({ cwd: worktree, name: 'test-app', waitSeconds: 10 });
      assert.equal(linked.url, `http://fix-ui.test-app.localhost:${port}`);
      assert.equal(linked.ready, true);
      assert.equal((await second.stop(linked.id)).running, false);
      assert.equal((await probe(main.url)).status, 200);
    });

    await t.test('readiness timeout leaves a managed process; stop is idempotent', async () => {
      const instance = manager();
      const pending = await instance.start({ cwd: repo, name: 'pending', command: ['node', '-e', 'setInterval(()=>{},1000)'], waitSeconds: 1 });
      assert.equal(pending.ready, false);
      assert.equal(pending.running, true);
      assert.equal((await instance.stop(pending.id)).running, false);
      assert.equal((await instance.stop(pending.id)).running, false);
    });

    await t.test('cancellation cleans up started process and route', async () => {
      const instance = manager();
      const controller = new AbortController();
      const starting = instance.start({ cwd: repo, name: 'cancelled', command: ['node', '-e', 'setInterval(()=>{},1000)'], waitSeconds: 10 }, controller.signal);
      const timer = setTimeout(() => controller.abort(), 1000);
      try { await assert.rejects(starting, /abort/i); }
      finally { clearTimeout(timer); }
      assert.equal([...instance.apps.values()].some(app => instance.summary(app).running), false);
      assert.doesNotMatch((await cli(['list'])).stdout, /cancelled/);
    });

    await t.test('invalid command fails with diagnostic log, not a false success', async () => {
      const instance = manager();
      await assert.rejects(instance.start({ cwd: repo, name: 'bad-command', command: ['pi-portless-nonexistent-executable'], waitSeconds: 5 }), /exited/i);
      assert.equal([...instance.apps.values()].some(app => instance.summary(app).running), false);
      await assert.rejects(instance.start({ cwd: repo, name: 'flags', command: ['--force'] }), /not Portless flags/);
      await assert.rejects(instance.start({ cwd: repo, name: '../bad' }), /lowercase app name/);
    });

    await t.test('nearest version file wins and invalid version text fails closed', async () => {
      const nested = join(repo, 'nested');
      await mkdir(nested);
      assert.equal(await projectVersion(nested), '24');
      await writeFile(join(nested, '.nvmrc'), '22');
      assert.equal(await projectVersion(nested), '22');
      await writeFile(join(nested, '.nvmrc'), '24; echo bad');
      await assert.rejects(projectVersion(nested), /Unsupported Node version/);
    });

    await t.test('shutdown stops only owned servers and leaves proxy running', async () => {
      await first.shutdown();
      assert.equal(first.logs(main.id).running, false);
      assert.equal((await probe(main.url)).proxy, true);
      await assert.rejects(first.start({ cwd: repo, name: 'closed' }), /shutting down/);
    });
  } finally {
    await Promise.allSettled(managers.map(instance => instance.shutdown()));
    if (proxyStarted) await cli(['proxy', 'stop']);
    await rm(root, { recursive: true, force: true });
  }
});
