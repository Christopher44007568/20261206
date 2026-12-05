// Real-browser end-to-end check via Playwright installed on this
// machine. Run: node test/e2e.mjs  (expects the Go server on :8093)
import { createRequire } from "node:module";
const require = createRequire("/home/hj/pwtest/");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:8093";
let passed = 0;
function check(name, cond) {
  if (!cond) throw new Error(`断言失败: ${name}`);
  passed++;
  console.log(`  ✓ ${name}`);
}

const browser = await chromium.launch({
  executablePath: "/home/hj/.cache/ms-playwright/chromium_headless_shell-1169/chrome-linux/headless_shell",
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));
page.on("console", (msg) => {
  if (msg.type() === "error" && !msg.text().includes("status of 500")) {
    errors.push(msg.text());
  }
});

console.log("真实浏览器 E2E：");
await page.request.post(`${BASE}/api/reset?delay=1`).then((r) => {
  if (!r.ok()) throw new Error("无法重置服务器状态，请确认 Go 服务已启动");
});
await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForSelector(".field-row");

// 1. 视觉顺序与 Tab 顺序一致
const visualOrder = await page.$$eval(
  ".field-row",
  (nodes) => nodes.map((n) => n.dataset.fieldId),
);
await page.focus(".field-input");
const tabSequence = [];
let guard = 0;
while (tabSequence.length < visualOrder.length && guard++ < 60) {
  const info = await page.evaluate(() => ({
    id: document.activeElement?.dataset?.fieldId || "",
    isFieldInput: document.activeElement?.classList?.contains("field-input") || false,
  }));
  if (info.isFieldInput) tabSequence.push(info.id);
  await page.keyboard.press("Tab");
}
check("初始视觉顺序包含全部 6 个字段", visualOrder.length === 6);
check("键盘 Tab 顺序与视觉顺序完全一致", JSON.stringify(tabSequence) === JSON.stringify(visualOrder));

// 2. 重排后视觉顺序与 Tab 顺序仍一致
const emailCard = page.locator(".field-row", { has: page.locator("#input-email") });
await emailCard.getByRole("button", { name: "后移" }).click();
await page.waitForTimeout(50);
const orderAfterMove = await page.$$eval(
  ".field-row",
  (nodes) => nodes.map((n) => n.dataset.fieldId),
);
check("后移后 email 与 phone 交换位置",
  orderAfterMove[1] === "phone" && orderAfterMove[2] === "email");
const tabAfterMove = await page.$$eval(".field-input",
  (nodes) => nodes.map((n) => n.dataset.fieldId));
check("重排后 Tab 顺序仍等于视觉顺序",
  JSON.stringify(tabAfterMove) === JSON.stringify(orderAfterMove));

// 3. 输入值与校验错误
await page.fill("#input-email", "bad-email");
await page.fill("#input-phone", "13800001111");
await page.locator(".field-row", { has: page.locator("#input-email") })
  .getByRole("button", { name: "隐藏" }).click();
await page.waitForTimeout(50);
check("隐藏后 email 不在表单 DOM 中", await page.locator("#input-email").count() === 0);
const recoverText = await page.locator("#recover-root").innerText();
check("可恢复区保留 email 的值", recoverText.includes("bad-email"));
check("可恢复区保留 email 的错误", recoverText.includes("邮箱"));

// 4. 切换设备：桌面草稿保留，手机配置独立
await page.getByRole("tab", { name: /手机/ }).click();
await page.waitForTimeout(50);
const mobileRecover = await page.locator("#recover-root").innerText();
check("手机视图不含桌面草稿污染（email 未泄漏）", !mobileRecover.includes("bad-email"));
check("手机视图保留自己的隐藏字段 company", mobileRecover.includes("公司"));
await page.getByRole("tab", { name: /桌面/ }).click();
await page.waitForTimeout(50);
const recoverAgain = await page.locator("#recover-root").innerText();
check("切回桌面后未保存草稿仍在（email 仍隐藏）", recoverAgain.includes("bad-email"));

// 5. 还原隐藏字段，值与错误回到输入控件
await page.getByRole("button", { name: "还原字段" }).click();
await page.waitForTimeout(50);
check("还原后 email 输入框回到 DOM", await page.locator("#input-email").count() === 1);
check("还原后输入值保留", await page.inputValue("#input-email") === "bad-email");
check("还原后错误样式保留",
  await page.locator("#input-email").evaluate((el) => el.classList.contains("has-error")));

// 6. 模拟后台变更不挤掉脏草稿
await page.getByRole("button", { name: /模拟后台变更/ }).click();
await page.waitForTimeout(700);
const status = await page.locator("#status-text").innerText();
check("后台合并提示草稿保留", status.includes("草稿"));
check("草稿仍为脏状态", (await page.locator("#dirty-list").innerText()).includes("未保存"));

// 7. 保存失败回滚（服务端 fail=1 需要拦截请求改写 URL）
await page.fill("#input-fullName", "张三");
await page.fill("#input-email", "zhang@example.com");
await page.fill("#input-address", "上海市浦东新区");
await page.route("**/api/layout?**", async (route) => {
  const url = new URL(route.request().url());
  url.searchParams.set("fail", "1");
  await route.continue({ url: url.toString() });
});
const serverSnapshot = await page.request.get(`${BASE}/api/layout?delay=1`)
  .then((r) => r.json());
const serverOrder = serverSnapshot.data.devices.desktop.groups
  .flatMap((g) => g.fieldIds);
await page.getByRole("button", { name: "保存当前设备" }).click();
await page.waitForTimeout(900);
const orderAfterFail = await page.$$eval(".field-row",
  (nodes) => nodes.map((n) => n.dataset.fieldId));
check("保存失败后顺序回滚为服务器快照",
  JSON.stringify(orderAfterFail) === JSON.stringify(serverOrder));
check("状态栏提示已恢复原顺序",
  (await page.locator("#status-text").innerText()).includes("恢复原顺序"));
await page.unroute("**/api/layout?**");

// 8. 正常保存成功并清除脏标记
await page.locator(".field-row", { has: page.locator("#input-email") })
  .getByRole("button", { name: "后移" }).click();
await page.waitForTimeout(50);
await page.getByRole("button", { name: "保存当前设备" }).click();
await page.waitForTimeout(900);
check("保存成功后桌面设备标记为已同步",
  !(await page.locator("#dirty-list").innerText()).match(/桌面[\s\S]*未保存/));

check("浏览器控制台无 JS 错误", errors.length === 0);
if (errors.length) console.error(errors);
await browser.close();
console.log(`\n${passed} 个 E2E 断言全部通过`);
