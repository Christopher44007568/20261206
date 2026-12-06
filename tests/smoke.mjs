// End-to-end behavioral smoke for the cross-field contradiction detector.
// Run with a Playwright-capable Node environment, e.g.:
//   BASE=http://127.0.0.1:18053 node tests/smoke.mjs
// The script exercises the exact clauses of the task: four conflict families
// with both sources, hidden-section overview inclusion, per-key manual
// confirmation isolation, reason-backed recoverable ignore, field-version
// recompute, cancel/history-only stale data and re-location of canceled jobs.
import { chromium } from "playwright";

const BASE = process.env.BASE || "http://127.0.0.1:18053";
const CHROME_BIN = process.env.CHROME_BIN || "";

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    failures.push(`${name} ${extra}`);
    console.error(`  ✗ ${name} ${extra}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME_BIN || undefined,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("favicon")) errors.push(`console: ${m.text()}`);
  });
  page._errors = errors;
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="conflict-card"]', { timeout: 15000 });
  return { context, page };
}

try {
  console.log("\n[1] 总览：四类 13 条 + 隐藏分区 4 条 + 双方来源");
  {
    const { context, page } = await newPage();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="conflict-card"]').length >= 13, null, { timeout: 8000 });
    const total = await page.locator('[data-testid="stat-total"] .stat-num').textContent();
    check("总冲突数 = 13", total.trim() === "13", `got ${total}`);
    const kindNums = {};
    for (const k of ["date", "number", "option", "attachment"]) {
      kindNums[k] = (await page.locator(`[data-testid="stat-${k}"] .stat-num`).textContent()).trim();
    }
    check("分类计数 date=3 number=4 option=3 attachment=3",
      kindNums.date === "3" && kindNums.number === "4" && kindNums.option === "3" && kindNums.attachment === "3",
      JSON.stringify(kindNums));
    const hiddenNum = (await page.locator('[data-testid="stat-hidden"] .stat-num').textContent()).trim();
    check("隐藏分区矛盾数 = 4", hiddenNum === "4", `got ${hiddenNum}`);
    const cards = page.locator('[data-testid="conflict-card"]');
    check("渲染 13 张冲突卡片", await cards.count() === 13, `count=${await cards.count()}`);
    check("每条冲突都有两个来源块", await page.locator('[data-testid="conflict-source"]').count() === 26,
      `sources=${await page.locator('[data-testid="conflict-source"]').count()}`);
    const dateCard = page.locator('article[data-testid="conflict-card"][data-key="date:r-date-range-order"]');
    await dateCard.waitFor();
    const dateText = await dateCard.innerText();
    check("日期冲突显示双方字段来源", dateText.includes("开始日期") && dateText.includes("结束日期") && dateText.includes("2026-12-10") && dateText.includes("2026-12-01"), dateText.slice(0, 200));
    check("来源带字段版本", dateText.includes("字段版本 v3") && dateText.includes("字段版本 v2"));
    const hiddenCard = page.locator('article[data-testid="conflict-card"][data-key="date:r-hd-date-order"]');
    check("隐藏分区矛盾进入总览并带标记", await hiddenCard.count() === 1 && (await hiddenCard.innerText()).includes("隐藏分区"));
    const attMissing = page.locator('article[data-testid="conflict-card"][data-key="attachment:r-att-license-missing:att-9002"]');
    const attText = await attMissing.innerText();
    check("附件冲突说明附件库来源", attText.includes("附件登记库") && attText.includes("att-9002") && attText.includes("找不到"), attText.slice(0, 240));

    console.log("\n[2] 类型筛选与隐藏开关");
    for (const [filter, n] of [["date", 3], ["number", 4], ["option", 3], ["attachment", 3]]) {
      await page.click(`.chip[data-filter="${filter}"]`);
      await sleep(120);
      const count = await page.locator('#conflictList > article[data-testid="conflict-card"]').count();
      check(`筛选 ${filter} 显示 ${n} 条`, count === n, `got ${count}`);
    }
    await page.click('.chip[data-filter="all"]');
    await page.check("#hiddenToggle");
    await page.uncheck("#hiddenToggle");
    await sleep(120);
    const visibleOnly = await page.locator('[data-testid="conflict-card"]').count();
    check("关闭隐藏开关后仅显示 9 条可见矛盾", visibleOnly === 9, `got ${visibleOnly}`);
    await page.check("#hiddenToggle");
    await sleep(120);
    check("重新开启隐藏开关恢复 13 条", await page.locator('[data-testid="conflict-card"]').count() === 13);

    console.log("\n[3] 人工确认隔离 + 修复一组不清空其他确认 + 版本重算");
    await page.click('[data-key="number:r-num-spent-budget"][data-testid="card-confirm"]');
    await page.waitForSelector('[data-key="number:r-num-spent-budget"] [data-testid="confirm-line"]', { timeout: 5000 });
    await page.click('[data-key="option:r-opt-level-cycle:enterprise~monthly"][data-testid="card-confirm"]');
    await page.waitForSelector('[data-key="option:r-opt-level-cycle:enterprise~monthly"] [data-testid="confirm-line"]', { timeout: 5000 });
    check("两条其他冲突均有人工确认记录", true);

    await page.click('[data-testid="tab-form"]');
    await page.waitForSelector('[data-field-id="f-ds-end"]');
    await page.fill('[data-field-id="f-ds-end"] input[type="date"]', "2026-12-20");
    await page.dispatchEvent('[data-field-id="f-ds-end"] input[type="date"]', "change");
    await page.waitForFunction(() => !document.querySelector('article[data-testid="conflict-card"][data-key="date:r-date-range-order"]'), null, { timeout: 6000 });
    await page.click('[data-testid="tab-overview"]');
    await sleep(200);
    check("修复日期组后该冲突消失（12 条）", await page.locator('[data-testid="conflict-card"]').count() === 12,
      `count=${await page.locator('[data-testid="conflict-card"]').count()}`);
    check("修复一组后数值冲突的人工确认仍在", await page.locator('[data-key="number:r-num-spent-budget"] [data-testid="confirm-line"]').count() === 1);
    check("修复一组后选项冲突的人工确认仍在", await page.locator('[data-key="option:r-opt-level-cycle:enterprise~monthly"] [data-testid="confirm-line"]').count() === 1);

    console.log("\n[4] 字段版本变化触发重算（版本+1 按钮）");
    await page.click('[data-testid="tab-form"]');
    const beforeVer = await page.locator('[data-field-id="f-nb-spent"] [data-version-badge]').textContent();
    await page.click('[data-field-id="f-nb-spent"] [data-field-act="bump-version"]');
    await page.waitForFunction((prev) => {
      const el = document.querySelector('[data-field-id="f-nb-spent"] [data-version-badge]');
      return el && el.textContent !== prev;
    }, beforeVer, { timeout: 4000 });
    const afterVer = await page.locator('[data-field-id="f-nb-spent"] [data-version-badge]').textContent();
    check("字段版本号递增", afterVer.includes("v5") && beforeVer.includes("v4"), `${beforeVer} -> ${afterVer}`);
    await context.close();
  }

  console.log("\n[5] 取消任务：过期数据仅入历史，结论不变，取消对象可重新定位（重复动作）");
  {
    const { context, page } = await newPage();
    await page.fill('[data-testid="delay-ms"]', "2500");
    await page.click('[data-testid="detect-btn"]');
    await page.click('[data-testid="tab-history"]');
    await page.waitForSelector('[data-testid="cancel-job"]', { timeout: 5000 });
    await page.click('[data-testid="cancel-job"]');
    await page.waitForSelector('[data-testid="job-stale-tag"]', { timeout: 8000 });
    const jobCard = page.locator('[data-testid="job-card"]').filter({ has: page.locator('[data-testid="job-stale-tag"]') }).first();
    const jobText = await jobCard.innerText();
    check("取消任务标记为已取消", jobText.includes("已取消"));
    check("过期数据仅进入历史并标注", jobText.includes("过期数据 · 仅入历史") && jobText.includes("迟到结果"));
    const conclusionText = await page.locator('[data-testid="conclusion-card"]').innerText();
    check("总览结论仍为基线最近确认结论 J-0", conclusionText.includes("J-0") && conclusionText.includes("最近确认"), conclusionText.slice(0, 160));

    await page.click('[data-testid="relocate-cancelled-job"]');
    await page.waitForSelector(".conflict-card.flash", { timeout: 4000 });
    check("取消对象可重新定位（卡片高亮）", true);
    const activeTab = await page.locator('.tab-btn.active').getAttribute("data-tab");
    check("重新定位切回总览页", activeTab === "overview", `tab=${activeTab}`);

    // 重复执行同类动作：再创建并取消一个任务，两个取消对象都能定位。
    await page.fill('[data-testid="delay-ms"]', "2500");
    await page.click('[data-testid="detect-btn"]');
    await page.click('[data-testid="tab-history"]');
    await sleep(300);
    const cancelBtns = page.locator('[data-testid="cancel-job"]');
    check("重复执行产生第二个可取消任务", await cancelBtns.count() >= 1);
    await cancelBtns.last().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="job-stale-tag"]').length >= 2, null, { timeout: 8000 });
    const relocateBtns = page.locator('[data-testid="relocate-cancelled-job"]');
    check("历史中保留两个取消对象的重新定位入口", await relocateBtns.count() === 2, `count=${await relocateBtns.count()}`);
    await relocateBtns.first().click();
    await page.waitForSelector(".conflict-card.flash", { timeout: 4000 });
    check("第一个取消对象仍可重新定位", true);
    const apiConclusion = await page.evaluate(async () => (await fetch("/api/detect/conclusion")).json());
    check("服务端最近确认结论始终未被取消任务覆盖", apiConclusion.jobId === "J-0", `jobId=${apiConclusion.jobId}`);
    await context.close();
  }

  console.log("\n[6] 忽略必须填写理由且可恢复；Go 端点边界数据不改变页面选择");
  {
    const { context, page } = await newPage();
    await page.click('[data-key="attachment:r-att-license-missing:att-9002"][data-testid="card-ignore"]');
    await page.waitForSelector('[data-testid="reason-modal"]:not([hidden])', { timeout: 5000 });
    await page.click('[data-testid="reason-ok"]');
    await page.waitForSelector('[data-testid="reason-error"]:has-text("忽略冲突必须填写理由")', { timeout: 3000 });
    check("空理由被拦截并提示", true);
    await page.fill('[data-testid="reason-input"]', "E2E 探针：资质附件线下补正后忽略");
    await page.click('[data-testid="reason-ok"]');
    await page.waitForSelector('[data-testid="reason-modal"]', { state: "hidden", timeout: 5000 });
    await page.waitForSelector('#ignoredOverview [data-testid="ignore-reason"]:has-text("E2E 探针")', { timeout: 5000 });
    check("忽略理由随冲突记录并在总览忽略区展示", true);
    await page.click('[data-testid="tab-ignored"]');
    await page.waitForSelector('[data-testid="ignored-card"]:has-text("E2E 探针")');
    check("已忽略页展示理由与恢复入口", await page.locator('[data-testid="ignored-restore"]').count() >= 1);
    await page.click('[data-testid="ignored-restore"]');
    await page.waitForSelector('[data-testid="ignored-card"]:has-text("已恢复")', { timeout: 5000 });
    await page.click('[data-testid="tab-overview"]');
    await page.waitForSelector('[data-key="attachment:r-att-license-missing:att-9002"][data-testid="conflict-card"]', { timeout: 5000 });
    check("恢复后冲突重新进入总览", true);

    // 边界用例加载：页面选择（当前 tab）不被改变。
    await page.selectOption('[data-testid="boundary-case-select"]', "date-boundary");
    await page.click('[data-testid="load-boundary-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="stat-total"] .stat-num')?.textContent?.trim() === "2", null, { timeout: 6000 });
    const activeTab = await page.locator('.tab-btn.active').getAttribute("data-tab");
    check("载入 Go 边界数据后页面选择保持在总览", activeTab === "overview", `tab=${activeTab}`);
    const dateCards = await page.locator('[data-testid="conflict-card"]').count();
    check("日期边界用例给出 2 条冲突", dateCards === 2, `count=${dateCards}`);
    const apiCases = await page.evaluate(async () => (await fetch("/api/test/boundary-cases")).json());
    check("Go 测试端点提供 6 个边界用例", apiCases.cases.length === 6, `n=${apiCases.cases.length}`);
    await context.close();
  }

  console.log("\n[7] 全页面无 JS 异常（最后一个上下文）");
  {
    const { context, page } = await newPage();
    await sleep(800);
    const errs = page._errors || [];
    check("页面无未捕获异常 / console 错误", errs.length === 0, errs.join(" | "));
    await context.close();
  }
} catch (err) {
  failed += 1;
  failures.push(`fatal: ${err.stack || err.message}`);
  console.error("FATAL", err);
} finally {
  await browser.close();
}

console.log(`\n==== E2E RESULT: ${passed} passed, ${failed} failed ====`);
if (failed) {
  console.error("FAILURES:\n - " + failures.join("\n - "));
  process.exit(1);
}
process.exit(0);
