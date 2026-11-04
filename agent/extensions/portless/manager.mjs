import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import http from 'node:http';
import https from 'node:https';

const exec = promisify(execFile);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = text => text.replace(/\x1b\[[0-9;]*m/g, '');
const TAIL_BYTES = 24 * 1024;
const LOG_BYTES = 5 * 1024 * 1024;

export function findRuntime() {
  for (const prefix of ['/opt/homebrew', '/usr/local']) {
    const node = join(prefix, 'opt/node/bin/node');
    const cli = join(prefix, 'bin/portless');
    if (existsSync(node) && existsSync(cli)) return { node, cli: realpathSync(cli) };
  }
  throw new Error('Homebrew Portless not found. Install once with: brew install portless');
}

export function appEnvironment(source) {
  const env = { ...source, NO_COLOR: '1', FORCE_COLOR: '0', PORTLESS_SYNC_HOSTS: '0' };
  // Sharing and port overrides must not leak in from a pane's environment.
  for (const key of ['PORTLESS', 'PORTLESS_FUNNEL', 'PORTLESS_TAILSCALE', 'PORTLESS_NGROK', 'PORTLESS_APP_PORT', 'PORTLESS_LAN', 'PORTLESS_LAN_IP']) delete env[key];
  return env;
}

export async function projectVersion(cwd) {
  let dir = cwd;
  while (true) {
    for (const name of ['.node-version', '.nvmrc']) {
      try {
        const version = (await readFile(join(dir, name), 'utf8')).trim();
        if (!/^[a-zA-Z0-9.*^~+/_-]+$/.test(version)) throw new Error(`Unsupported Node version in ${join(dir, name)}`);
        return version;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

// Connect only to loopback, even when a project's URL uses a custom domain.
// TLS trust is reported by doctor, not by this readiness probe.
export function probe(url, timeout = 1000) {
  const target = new URL(url);
  return new Promise(resolveProbe => {
    const request = (target.protocol === 'https:' ? https : http).request({
      hostname: '127.0.0.1', port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: '/', method: 'GET', headers: { Host: target.host },
      servername: target.hostname, rejectUnauthorized: false,
    }, response => {
      resolveProbe({ status: response.statusCode, proxy: response.headers['x-portless'] === '1' });
      response.destroy();
    });
    request.setTimeout(timeout, () => request.destroy(new Error('Probe timed out')));
    request.on('error', () => resolveProbe({ status: 0, proxy: false }));
    request.end();
  });
}

export class PortlessManager {
  constructor({ runtime, env = process.env, logDir = join(homedir(), '.pi/agent/portless-logs') } = {}) {
    this.runtime = runtime;
    this.env = appEnvironment(env);
    this.logDir = logDir;
    this.apps = new Map();
    this.queue = Promise.resolve();
    this.closed = false;
  }

  serialize(operation) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }

  async cli(args, cwd, signal) {
    const { node, cli } = this.runtime ?? findRuntime();
    const { stdout, stderr } = await exec(node, [cli, ...args], {
      cwd, env: this.env, signal, timeout: 15000, maxBuffer: 256 * 1024,
    });
    return clean(stdout + stderr).slice(-TAIL_BYTES);
  }

  summary(app) {
    return {
      id: app.id, cwd: app.cwd, name: app.name, url: app.url, pid: app.child.pid,
      running: Boolean(app.child.pid) && app.child.exitCode === null && app.child.signalCode === null,
      exitCode: app.child.exitCode, signal: app.child.signalCode, logPath: app.logPath,
      logCapped: app.bytes >= LOG_BYTES, error: app.error,
    };
  }

  async status(cwd, signal) {
    const routes = await this.cli(['list'], cwd, signal);
    const health = await this.cli(['doctor'], cwd, signal);
    return { routes, health, managed: [...this.apps.values()].map(app => this.summary(app)) };
  }

  start(input, signal) {
    return this.serialize(() => this.startApp(input, signal));
  }

  async startApp({ cwd, name, command = [], waitSeconds = 30 }, signal) {
    if (this.closed) throw new Error('Portless manager is shutting down.');
    signal?.throwIfAborted();
    if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(name) || name.length > 100 || name.split('.').some(label => label.length > 63)) throw new Error('Use a short lowercase app name, with dots or hyphens between words.');
    if (command.length && (!command[0] || command[0].startsWith('-') || command.some(arg => arg.includes('\0')))) throw new Error('command must be an executable and argument array, not Portless flags.');
    cwd = realpathSync(resolve(cwd));
    const url = (await this.cli(['get', name], cwd, signal)).trim();
    if (!/^https?:\/\/[^\s]+$/.test(url)) throw new Error(`Unexpected Portless URL: ${url}`);
    for (const app of this.apps.values()) {
      if (app.url === url && this.summary(app).running) throw new Error(`Already managed as ${app.id}. Inspect status/logs instead of starting again.`);
    }
    const health = await this.cli(['doctor'], cwd, signal);
    if (/LAN mode|Mode:.*LAN/i.test(health)) throw new Error('LAN-mode proxy is not supported by this local-only tool.');
    if (!(await probe(url)).proxy) throw new Error('Portless proxy is not running. In your terminal run: portless proxy start. Complete any certificate/sudo prompts there, then retry.');

    const runtime = this.runtime ?? findRuntime();
    const args = [runtime.cli, 'run', '--name', name, ...command];
    const version = await projectVersion(cwd);
    const env = { ...this.env };
    if (version) {
      // Resolve PATH first: fnm's wrapper does not forward SIGINT to Portless.
      const { stdout } = await exec('fnm', ['exec', '--using', version, '--', runtime.node, '-p', 'process.env.PATH'], {
        cwd, env, signal, timeout: 15000, maxBuffer: 64 * 1024,
      });
      env.PATH = stdout.trim();
      if (!env.PATH || env.PATH.includes('\n')) throw new Error('fnm did not return a usable project PATH.');
    }
    signal?.throwIfAborted();
    mkdirSync(this.logDir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const logPath = join(this.logDir, `${id}.log`);
    writeFileSync(logPath, '', { mode: 0o600, flag: 'wx' });
    const child = spawn(runtime.node, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const app = { id, cwd, name, url, child, logPath, bytes: 0, tail: '', announced: false, error: undefined };
    this.apps.set(id, app);
    const capture = data => {
      const output = app.tail + clean(data.toString());
      app.announced ||= output.includes('Running:');
      app.tail = Buffer.from(output).subarray(-TAIL_BYTES).toString('utf8');
      if (app.bytes < LOG_BYTES) {
        const chunk = data.subarray(0, LOG_BYTES - app.bytes);
        try { appendFileSync(logPath, chunk); app.bytes += chunk.length; }
        catch (error) { app.error = `Log write failed: ${error.message}`; }
      }
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.on('error', error => { app.error = error.message; });
    const abort = () => { if (this.summary(app).running) child.kill('SIGINT'); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const deadline = Date.now() + waitSeconds * 1000;
      do {
        signal?.throwIfAborted();
        if (!this.summary(app).running) throw new Error(`Portless exited. ${app.error ?? ''}\n${app.tail}\nLog: ${logPath}`);
        // Do not mistake an older app on the same hostname for this process.
        if (app.error) throw new Error(app.error);
        if (app.announced) {
          const response = await probe(url);
          if (response.proxy && ((response.status >= 200 && response.status < 400) || response.status === 401 || response.status === 403)) {
            signal?.throwIfAborted();
            if (!this.summary(app).running) throw new Error(`Server exited during readiness check. Log: ${logPath}`);
            return { ...this.summary(app), ready: true, httpStatus: response.status, nodeVersion: version ?? 'inherited PATH', readiness: 'HTTP 2xx/3xx or auth 401/403 through loopback proxy; TLS trust is not checked by this probe.' };
          }
        }
        await sleep(200);
      } while (Date.now() < deadline);
      return { ...this.summary(app), ready: false, message: 'Startup wait expired; process may still be starting. Inspect logs/status before retrying.' };
    } catch (error) {
      await this.stopApp(app);
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  get(id) {
    const app = this.apps.get(id);
    if (!app) throw new Error('Unknown managed id. Only this Pi session’s servers can be read or stopped. Use status for ids.');
    return app;
  }

  logs(id) {
    const app = this.get(id);
    return { ...this.summary(app), tail: app.tail, message: 'Latest 24 KiB in memory. Disk log keeps the first 5 MiB. Logs may contain application secrets.' };
  }

  async stopApp(app) {
    if (!this.summary(app).running) return this.summary(app);
    // Portless forwards SIGINT and cleans its own child process tree/routes.
    app.child.kill('SIGINT');
    const deadline = Date.now() + 8000;
    while (this.summary(app).running && Date.now() < deadline) await sleep(100);
    if (this.summary(app).running) throw new Error(`Server did not stop; id=${app.id}, pid=${app.child.pid}. Inspect before taking further action.`);
    return this.summary(app);
  }

  stop(id) { return this.serialize(() => this.stopApp(this.get(id))); }

  shutdown() {
    this.closed = true;
    return this.serialize(async () => {
      const results = await Promise.allSettled([...this.apps.values()].map(app => this.stopApp(app)));
      const failed = results.filter(result => result.status === 'rejected');
      if (failed.length) throw new Error(`${failed.length} managed server(s) did not stop. Shared proxy was left untouched.`);
    });
  }
}
