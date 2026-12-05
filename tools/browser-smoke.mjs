import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.SMOKE_PORT || '18024';
const baseUrl = `http://127.0.0.1:${port}`;
const artifactPath = path.join(root, 'artifacts', 'browser-smoke.json');

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
    '/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const which = spawnSync('bash', ['-lc', 'command -v google-chrome || command -v chromium || command -v chromium-browser'], { encoding: 'utf8' });
  const found = which.stdout.trim().split('\n')[0];
  return found && existsSync(found) ? found : null;
}

async function waitForHealth(maxAttempts = 60) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return await response.json();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error('Go proxy health check timed out');
}

function killProcessTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'linux' && child.pid) {
      spawnSync('pkill', ['-P', String(child.pid)], { stdio: 'ignore' });
    }
    child.kill('SIGTERM');
  } catch {
    child.kill('SIGKILL');
  }
}

function parseSmokeReport(dom) {
  const marker = 'IME_SMOKE_RESULT ';
  const start = dom.indexOf(marker);
  if (start < 0) {
    const failMarker = 'IME_SMOKE_FAIL ';
    const failStart = dom.indexOf(failMarker);
    if (failStart >= 0) {
      const tail = dom.slice(failStart + failMarker.length);
      const end = tail.indexOf('</div>');
      return { ok: false, parseError: 'page reported IME_SMOKE_FAIL', raw: tail.slice(0, end >= 0 ? end : 2000) };
    }
    return { ok: false, parseError: 'smoke marker not found', domTail: dom.slice(-2000) };
  }
  const jsonStart = start + marker.length;
  const tail = dom.slice(jsonStart);
  const end = tail.indexOf('</div>');
  const jsonText = tail.slice(0, end >= 0 ? end : 4000);
  try {
    return JSON.parse(jsonText);
  } catch (error) {
    return { ok: false, parseError: error.message, rawJson: jsonText.slice(0, 2000) };
  }
}

async function main() {
  mkdirSync(path.dirname(artifactPath), { recursive: true });
  const chrome = findChrome();
  if (!chrome) throw new Error('未找到 Chrome/Chromium，可设置 CHROME_BIN');

  console.log(`[smoke] starting Go proxy on ${baseUrl}`);
  const server = spawn('go', ['run', '.', '-addr', `127.0.0.1:${port}`], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '' }
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += chunk.toString(); });
  server.stderr.on('data', (chunk) => { serverLog += chunk.toString(); });

  let exitCode = 1;
  try {
    const health = await waitForHealth();
    console.log(`[smoke] health ok: ${health.service} scenes=${health.scenes}`);

    const chromeArgs = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--virtual-time-budget=20000',
      '--dump-dom',
      `${baseUrl}/?smoke=1`
    ];
    console.log(`[smoke] running ${chrome}`);
    const chromeRun = spawnSync(chrome, chromeArgs, {
      encoding: 'utf8',
      timeout: 90000,
      maxBuffer: 30 * 1024 * 1024
    });
    if (chromeRun.error) throw chromeRun.error;
    if (chromeRun.status !== 0) {
      throw new Error(`Chrome exited ${chromeRun.status}: ${chromeRun.stderr?.slice(0, 2000)}`);
    }

    const report = parseSmokeReport(chromeRun.stdout || '');
    const artifact = {
      at: new Date().toISOString(),
      baseUrl,
      chrome,
      health,
      report,
      serverLogTail: serverLog.slice(-4000)
    };
    writeFileSync(artifactPath, JSON.stringify(artifact, null, 2));
    console.log(`[smoke] report written to ${path.relative(root, artifactPath)}`);
    console.log(JSON.stringify(report, null, 2).slice(0, 12000));

    const assertions = report.assertions || {};
    const failed = Object.entries(assertions).filter(([, value]) => !value).map(([name]) => name);
    if (!report.ok || failed.length > 0 || report.parseError) {
      throw new Error(`browser smoke failed: ${failed.join(', ') || report.parseError || 'unknown'}`);
    }
    exitCode = 0;
  } finally {
    killProcessTree(server);
  }
  process.exit(exitCode);
}

main().catch((error) => {
  console.error('[smoke] failed:', error);
  process.exit(1);
});
