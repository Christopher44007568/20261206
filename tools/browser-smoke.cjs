#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync, spawn } = require("child_process");

const root = path.resolve(__dirname, "..");
const artifactDir = path.join(root, "artifacts");
const tmpDir = path.join(root, ".tmp-go");
fs.mkdirSync(artifactDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });

const port = Number(process.env.SMOKE_PORT || 18023);
const baseUrl = `http://127.0.0.1:${port}`;
function resolveChrome() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  const candidates = [
    "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome",
    "/home/hj/.cache/ms-playwright/chromium-1169/chrome-linux/chrome",
    "/home/hj/.cache/puppeteer/chrome/linux-157.0.8103.50/chrome-linux64/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}
const executablePath = resolveChrome();
const checks = [];
const consoleErrors = [];
const pageErrors = [];

function check(name, condition, detail) {
  checks.push({ name, ok: Boolean(condition), detail: detail === undefined ? null : detail });
  if (!condition) {
    console.error(`FAIL: ${name}`, detail ?? "");
  } else {
    console.log(`PASS: ${name}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return true;
    } catch {
      // Server is still starting.
    }
    await sleep(250);
  }
  return false;
}

function loadPlaywright() {
  const modules = [
    process.env.PLAYWRIGHT_MODULE,
    "playwright",
    "playwright-core",
  ].filter(Boolean);
  const feedbackRoot = "/home/hj/userfeedback2";
  try {
    for (const directory of fs.readdirSync(feedbackRoot)) {
      const candidate = path.join(feedbackRoot, directory, "web", "node_modules", "playwright");
      if (fs.existsSync(path.join(candidate, "index.js"))) modules.push(candidate);
    }
  } catch {
    // The standard npm resolution paths are enough in a normal project.
  }
  let lastError;
  for (const moduleName of modules) {
    try {
      const loaded = require(moduleName);
      if (loaded?.chromium) return loaded;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Cannot load Playwright. Set PLAYWRIGHT_MODULE or NODE_PATH. Last error: ${lastError?.message}`);
}

async function startServer() {
  const binary = path.join(tmpDir, "css-lp-smoke");
  execSync("go build -o " + JSON.stringify(binary) + " .", {
    cwd: root,
    env: { ...process.env, GOTMPDIR: tmpDir, TMPDIR: tmpDir },
    stdio: "inherit",
  });
  const log = fs.createWriteStream(path.join(artifactDir, "browser-smoke-server.log"));
  const server = spawn(binary, [], {
    cwd: root,
    env: { ...process.env, PORT: String(port), GOTMPDIR: tmpDir, TMPDIR: tmpDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => log.write(chunk));
  server.stderr.on("data", (chunk) => log.write(chunk));
  const healthy = await waitForHealth(baseUrl);
  if (!healthy) {
    server.kill("SIGTERM");
    throw new Error("Go smoke server did not become healthy");
  }
  return server;
}

async function resetDemo() {
  try {
    await fetch(`${baseUrl}/api/demo/reset`, { method: "POST" });
  } catch {
    // The report still records the browser failure.
  }
}

async function main() {
  const playwright = loadPlaywright();
  const server = await startServer();
  let browser;
  try {
    browser = await playwright.chromium.launch({
      headless: true,
      executablePath,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.stack || error.message));
    await runBrowserChecks(page);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await resetDemo();
    server.kill("SIGTERM");
  }

  const failed = checks.filter((item) => !item.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl,
    checks,
    consoleErrors,
    pageErrors,
    passed: checks.length - failed.length,
    failed: failed.length,
  };
  fs.writeFileSync(path.join(artifactDir, "browser-smoke.json"), JSON.stringify(report, null, 2));
  console.log(`\nSmoke report: artifacts/browser-smoke.json (${report.passed}/${checks.length} passed)`);
  if (failed.length || consoleErrors.length || pageErrors.length) {
    process.exitCode = 1;
  }
}

async function runBrowserChecks(page) {
  await page.goto(baseUrl + "/", { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForSelector("#diff-list .diff-card", { timeout: 20000 });
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll("#measure-tbody tr");
    return rows.length > 0 && !document.querySelector("#measure-tbody td.muted")?.textContent.includes("测量中");
  }, { timeout: 20000 });

  const initial = await page.evaluate(() => {
    const afterHost = document.querySelector("#after-host");
    const shadow = afterHost.shadowRoot;
    const nickname = shadow?.querySelector("[data-role='nickname']");
    return {
      diffCards: document.querySelectorAll("#diff-list .diff-card").length,
      measureRows: document.querySelectorAll("#measure-tbody tr").length,
      hostDirection: getComputedStyle(afterHost).direction,
      nicknameAttribute: nickname?.getAttribute("dir") || null,
      nicknameDirection: nickname ? getComputedStyle(nickname).direction : null,
      sceneTabs: document.querySelectorAll(".scene-tab").length,
    };
  });
  check("initial scan renders 43 replacement cards", initial.diffCards === 43, initial);
  check("profile scene has 16 measurement rows", initial.measureRows === 16, initial);
  check("LTR host direction is ltr", initial.hostDirection === "ltr", initial);
  check("nickname keeps explicit LTR in LTR preview",
    initial.nicknameAttribute === "ltr" && initial.nicknameDirection === "ltr", initial);
  check("three component scenes are available", initial.sceneTabs === 3, initial);

  await page.click('.dir-btn[data-dir="rtl"]');
  await page.waitForFunction(() => document.querySelector("#after-host")?.dataset.previewDir === "rtl", { timeout: 5000 });
  await sleep(1200);

  const rtl = await page.evaluate(() => {
    const afterHost = document.querySelector("#after-host");
    const shadow = afterHost.shadowRoot;
    const card = shadow?.querySelector(".profile-card");
    const nickname = shadow?.querySelector("[data-role='nickname']");
    const rows = Array.from(document.querySelectorAll("#measure-tbody tr")).map((row) => {
      const cells = Array.from(row.querySelectorAll("td")).map((cell) => cell.innerText.trim());
      return { property: cells[0] || "", selector: cells[1] || "", ltr: cells[2] || "", rtl: cells[3] || "", conclusion: cells[4] || "" };
    });
    const avatarMarginEnd = rows.find((row) => row.selector.includes(".profile-avatar") && row.property.includes("margin-right"));
    const cardBorderStart = rows.find((row) => row.selector.trim() === ".profile-card" && row.property.includes("border-left"));
    return {
      hostDirection: getComputedStyle(afterHost).direction,
      cardDirection: card ? getComputedStyle(card).direction : null,
      nicknameAttribute: nickname?.getAttribute("dir") || null,
      nicknameDirection: nickname ? getComputedStyle(nickname).direction : null,
      avatarMarginEnd,
      cardBorderStart,
      mirroredRows: rows.filter((row) => row.conclusion.includes("RTL 镜像")).length,
      numericRtlDeltas: rows.filter((row) => Math.abs(parseFloat(row.rtl)) > 1).length,
    };
  });
  check("RTL toggle changes preview host computed direction", rtl.hostDirection === "rtl", rtl);
  check("migrated profile component inherits RTL", rtl.cardDirection === "rtl", rtl);
  check("nickname remains LTR under RTL host",
    rtl.nicknameAttribute === "ltr" && rtl.nicknameDirection === "ltr", rtl);
  check("margin-right migration has real RTL geometry delta",
    rtl.avatarMarginEnd && Math.abs(parseFloat(rtl.avatarMarginEnd.rtl)) >= 3, rtl.avatarMarginEnd);
  check("border-left migration has measured RTL effect",
    rtl.cardBorderStart && Math.abs(parseFloat(rtl.cardBorderStart.rtl)) >= 1, rtl.cardBorderStart);
  check("measurement table distinguishes RTL mirror rows", rtl.mirroredRows >= 3, rtl);
  check("multiple rows report nonzero RTL layout deltas", rtl.numericRtlDeltas >= 5, rtl);

  await page.click('[data-scene="code"]');
  await sleep(1200);
  const codeGuard = await page.evaluate(() => {
    const shadow = document.querySelector("#after-host").shadowRoot;
    const code = shadow?.querySelector("pre.code-block");
    const filename = shadow?.querySelector("[data-role='code-filename']");
    return {
      hostDirection: getComputedStyle(document.querySelector("#after-host")).direction,
      codeAttribute: code?.getAttribute("dir") || null,
      codeDirection: code ? getComputedStyle(code).direction : null,
      filenameDirection: filename ? getComputedStyle(filename).direction : null,
      codeKeepsPhysicalText: code?.textContent.includes("margin-left") && code?.textContent.includes("border-right"),
    };
  });
  check("code snippet stays LTR inside RTL preview",
    codeGuard.codeAttribute === "ltr" && codeGuard.codeDirection === "ltr" && codeGuard.filenameDirection === "ltr", codeGuard);
  check("code snippet content remains readable physical CSS", codeGuard.codeKeepsPhysicalText === true, codeGuard);

  await page.check("#diff-list .diff-card:first-child .diff-check");
  await page.click("#import-selected-btn");
  await page.waitForSelector("#change-list [data-revert]", { timeout: 10000 });
  await page.click("#change-list [data-revert]");
  await page.waitForSelector("#change-list .change-card.reverted", { timeout: 10000 });
  const revertState = await page.evaluate(async () => {
    const response = await fetch("/api/migrations/changes");
    const data = await response.json();
    return (data.changes || []).map((change) => ({ id: change.id, status: change.status, property: change.property }));
  });
  check("one UI import creates one revertible change", revertState.length >= 1 && revertState.some((c) => c.status === "reverted"), revertState);

  await page.click("#parallel-run-btn");
  await page.waitForFunction(() =>
    document.querySelectorAll("#parallel-results .entry-result").length === 3 &&
    !document.querySelector("#parallel-run-btn").disabled, { timeout: 15000 });
  const parallel = await page.evaluate(() => ({
    boxes: Array.from(document.querySelectorAll("#parallel-results .entry-result")).map((box) => ({
      entry: box.querySelector(".entry-head span")?.textContent,
      reused: box.className.includes("reused"),
      failed: box.className.includes("failed"),
      text: box.innerText,
    })),
  }));
  check("parallel UI renders web/cli/api entries", parallel.boxes.length === 3, parallel);
  check("parallel same operation has one first execution and reused entries",
    parallel.boxes.filter((box) => box.reused).length >= 2 && parallel.boxes.every((box) => !box.failed), parallel);

  check("no browser console errors", consoleErrors.length === 0, consoleErrors);
  check("no uncaught page errors", pageErrors.length === 0, pageErrors);
}

main().catch((error) => {
  console.error(error);
  checks.push({ name: "smoke runner", ok: false, detail: error.stack || error.message });
  fs.writeFileSync(path.join(artifactDir, "browser-smoke.json"), JSON.stringify({
    generatedAt: new Date().toISOString(), checks, consoleErrors, pageErrors,
    passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length, fatal: error.message,
  }, null, 2));
  process.exit(1);
});
