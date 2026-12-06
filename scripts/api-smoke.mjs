#!/usr/bin/env node
// Go 测试端点 API 冒烟：版本标记、稳定顺序、任务身份唯一性、回滚裁决与台账。
const BASE = process.env.BASE_URL || "http://127.0.0.1:18012";

let failures = 0;
let assertions = 0;
function check(name, cond, extra = "") {
  assertions += 1;
  if (cond) {
    console.log("PASS - " + name);
  } else {
    failures += 1;
    console.error("FAIL - " + name + (extra ? " :: " + extra : ""));
  }
}

async function get(path) {
  const res = await fetch(BASE + path);
  return { status: res.status, body: await res.json() };
}
async function post(path, payload) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

const health = await get("/api/health");
check("health 200", health.status === 200);
check("health 标明响应版本", typeof health.body.version === "string" && health.body.version.includes("rfo-response"));

const catalog = await get("/api/degradation/catalog");
check("catalog 200", catalog.status === 200);
check("catalog 带 version", !!catalog.body.version && catalog.body.version.includes("rfo-catalog"));
check("catalog 稳定顺序 script,style,font,image", JSON.stringify(catalog.body.order) === JSON.stringify(["script", "style", "font", "image"]));
check("catalog 4 类资源", catalog.body.resources.length === 4);
check("catalog 11 个功能", catalog.body.features.length === 11);
check("资源顺序与规范一致", catalog.body.resources.map((r) => r.kind).join(",") === "script,style,font,image");
check("桩资源全部 local://", catalog.body.resources.every((r) => r.primary.uri.startsWith("local://") && r.alternative.uri.startsWith("local://") && r.primary.local));
check("三条降级路径", JSON.stringify(catalog.body.strategies) === JSON.stringify(["alternative", "placeholder", "disable"]));

const rollbackReq = {
  priority: ["image", "script", "style", "font"],
  failures: { image: true, script: true },
  strategies: { image: "alternative", script: "disable" },
  altFailures: { image: true },
  previous: { image: "placeholder" },
};
const run1 = await post("/api/degradation/run", rollbackReq);
check("run1 200", run1.status === 200, JSON.stringify(run1.body));
check("run1 带顶层 version", run1.body.version === "rfo-response-v1");
check("run1 签发 taskId", /^rfo-task-\d{6}$/.test(run1.body.taskId || ""), run1.body.taskId);
check("run1 有序号", run1.body.sequence >= 1 && !!run1.body.runVersion);
check("run1 保留用户优先级", JSON.stringify(run1.body.priority) === JSON.stringify(["image", "script", "style", "font"]));
check("run1 决策数组为稳定规范顺序", JSON.stringify(run1.body.decisions.map((d) => d.kind)) === JSON.stringify(["script", "style", "font", "image"]));
const imageDecision = run1.body.decisions.find((d) => d.kind === "image");
check("图片优先级排名为 1", imageDecision.priorityRank === 1);
check("替代失败触发回滚", imageDecision.expectRollback === true && imageDecision.outcome === "rollback");
check("回滚目标为上一占位态", imageDecision.rollbackTo === "rollback-placeholder");
check("回滚步骤不标记网络", imageDecision.steps.every((s) => s.network === false));
const scriptDecision = run1.body.decisions.find((d) => d.kind === "script");
check("脚本禁用裁决", scriptDecision.outcome === "disabled" && scriptDecision.effectiveMode === "disabled");
const galleryFeature = run1.body.features.find((f) => f.id === "feat-interactive-gallery");
check("复合图集按图片回滚裁决", galleryFeature.winnerKind === "image" && galleryFeature.mode === "rollback-placeholder");
check("网络审计资源真实请求为 0", run1.body.network.realResourceRequests === 0);

const run2 = await post("/api/degradation/run", rollbackReq);
check("run2 200", run2.status === 200);
check("再次执行签发不同任务身份", run2.body.taskId !== run1.body.taskId, `${run1.body.taskId} vs ${run2.body.taskId}`);
check("任务序号单调递增", run2.body.sequence === run1.body.sequence + 1);

const ledger = await get("/api/degradation/runs");
check("台账 200 且顺序为 sequence-asc", ledger.status === 200 && ledger.body.order === "sequence-asc");
check("台账至少 2 条", ledger.body.runs.length >= 2);
const seqs = ledger.body.runs.map((r) => r.sequence);
check("台账序号稳定升序", JSON.stringify(seqs) === JSON.stringify(seqs.slice().sort((a, b) => a - b)));
check("台账包含两次任务身份", ledger.body.runs.some((r) => r.taskId === run1.body.taskId) && ledger.body.runs.some((r) => r.taskId === run2.body.taskId));

const one = await get("/api/degradation/runs/" + run2.body.taskId);
check("按任务身份查询", one.status === 200 && one.body.run.taskId === run2.body.taskId);
const missing = await get("/api/degradation/runs/rfo-task-999999");
check("未知任务 404", missing.status === 404);

const bad = await post("/api/degradation/run", { priority: ["video", "script", "style", "font"] });
check("未知资源类型 400", bad.status === 400);
const badStrategy = await post("/api/degradation/run", { failures: { script: true }, strategies: { script: "explode" } });
check("未知路径 400", badStrategy.status === 400);

const index = await fetch(BASE + "/");
const html = await index.text();
check("首页 200 且含标题", index.status === 200 && html.includes("前端资源失败降级编排器"));
check("首页引用三个前端脚本", html.includes("js/stubs.js") && html.includes("js/hub.js") && html.includes("js/app.js"));

console.log(`\nAPI_SMOKE_${failures === 0 ? "OK" : "FAILED"} (${assertions} assertions, ${failures} failures)`);
process.exit(failures === 0 ? 0 : 1);
