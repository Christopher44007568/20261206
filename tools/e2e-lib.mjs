import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ARTIFACTS = path.join(ROOT, 'artifacts');
export const BUILD_DIR = path.join(ROOT, '.build', 'e2e');

export function ensureDirs() {
  mkdirSync(ARTIFACTS, { recursive: true });
  mkdirSync(path.join(ROOT, '.build', 'tmp'), { recursive: true });
  mkdirSync(path.join(ROOT, '.build', 'gocache'), { recursive: true });
  mkdirSync(BUILD_DIR, { recursive: true });
}

export function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

export function runGoBuild() {
  ensureDirs();
  const stamp = `${process.pid}-${Date.now()}`;
  const dir = path.join(BUILD_DIR, stamp);
  mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, 'lrr-server');
  const env = {
    ...process.env,
    GOCACHE: path.join(ROOT, '.build', 'gocache'),
    GOTMPDIR: path.join(ROOT, '.build', 'tmp'),
    TMPDIR: path.join(ROOT, '.build', 'tmp'),
    CGO_ENABLED: '0',
  };
  return new Promise((resolve, reject) => {
    const child = spawn('go', ['build', '-o', bin, './cmd/server'], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('close', (code) => {
      if (code === 0 && existsSync(bin)) resolve({ bin, dir });
      else reject(new Error(`go build failed (code ${code}): ${stderr.slice(-2000)}`));
    });
  });
}

export function startServer(bin, port) {
  const logPath = path.join(BUILD_DIR, `server-${port}.log`);
  const logFd = writeFileSync(logPath, '');
  const out = { fd: logFd };
  const child = spawn(bin, ['-addr', `127.0.0.1:${port}`, '-web', path.join(ROOT, 'web')], {
    cwd: ROOT,
    env: { ...process.env, TMPDIR: path.join(ROOT, '.build', 'tmp') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    try { appendFileSync(logPath, chunk); } catch { /* noop */ }
  });
  child.stderr.on('data', (chunk) => {
    try { appendFileSync(logPath, chunk); } catch { /* noop */ }
  });
  return {
    child, logPath,
    async health(timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/api/health`);
          if (res.ok) return await res.json();
        } catch { /* server still starting */ }
        await new Promise((r) => setTimeout(r, 150));
      }
      throw new Error(`server health timeout; see ${logPath}`);
    },
    stop() {
      try { child.kill('SIGTERM'); } catch { /* noop */ }
    },
  };
}

// The Playwright browser cache may live in the real user home while this agent
// process has an isolated HOME; discover the cached Chromium 1255 explicitly.
export function resolveBrowserEnv() {
  const candidates = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    '/home/hj/.cache/ms-playwright',
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, 'chromium-1255', 'chrome-linux64', 'chrome'))) {
      process.env.PLAYWRIGHT_BROWSERS_PATH = candidate;
      return candidate;
    }
  }
  return process.env.PLAYWRIGHT_BROWSERS_PATH || '';
}

export async function launchBrowser() {
  resolveBrowserEnv();
  const playwrightModule = await import('playwright');
  const chromium = playwrightModule.chromium || playwrightModule.default?.chromium;
  if (!chromium) throw new Error('playwright chromium API unavailable');
  const executableFallback = '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
  try {
    return await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  } catch (error) {
    if (!existsSync(executableFallback)) throw error;
    return await chromium.launch({
      headless: true,
      executablePath: executableFallback,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  }
}

export class Reporter {
  constructor(base) {
    this.base = base;
    this.checks = [];
    this.pageErrors = [];
    this.consoleErrors = [];
  }

  async check(name, fn) {
    try {
      const extra = await fn();
      const record = { name, ok: true, extra: extra === undefined ? null : extra };
      this.checks.push(record);
      console.log(`PASS - ${name}${extra ? ` :: ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`);
      return record;
    } catch (error) {
      const record = { name, ok: false, extra: null, error: error?.message || String(error) };
      this.checks.push(record);
      console.log(`FAIL - ${name} :: ${record.error}`);
      return record;
    }
  }

  attach(page) {
    page.on('pageerror', (error) => this.pageErrors.push(String(error?.message || error)));
    page.on('console', (message) => {
      if (message.type() === 'error') this.consoleErrors.push(message.text().slice(0, 300));
    });
  }

  writeResult() {
    const failures = this.checks.filter((c) => !c.ok);
    const result = {
      at: new Date().toISOString(),
      base: this.base,
      total: this.checks.length,
      passed: this.checks.filter((c) => c.ok).length,
      failures: failures.length,
      checks: this.checks,
      pageErrors: this.pageErrors,
      consoleErrorsSample: this.consoleErrors.slice(0, 12),
    };
    writeFileSync(path.join(ARTIFACTS, 'e2e-result.json'), JSON.stringify(result, null, 2));
    return result;
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(test, { timeout = 8000, interval = 80, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await test();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}
