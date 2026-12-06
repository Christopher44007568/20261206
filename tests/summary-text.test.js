import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAnnouncement,
  buildEmptySummary,
  buildErrorSummary,
  buildSummary,
  filterDescription,
} from "../web/js/summary-text.js";

const okState = {
  status: "ok",
  page: 3,
  pageSize: 10,
  q: "可访问性",
  category: "研究报告",
  total: 8,
  totalPages: 1,
  selectedCount: 2,
  focus: { id: "REC-0004", title: "可访问性对接联系人 #0004（负责人 周屿）" },
};

test("正常摘要合并页码、命中数、已选数与焦点记录", () => {
  const text = buildSummary(okState);
  assert.match(text, /^分页结果摘要：/);
  assert.match(text, /第 3 页，共 1 页，每页 10 条/);
  assert.match(text, /筛选命中 8 条/);
  assert.match(text, /关键词“可访问性”/);
  assert.match(text, /分类“研究报告”/);
  assert.match(text, /已选 2 项/);
  assert.match(text, /当前焦点记录：《可访问性对接联系人 #0004（负责人 周屿）》（REC-0004）/);
  assert.ok(text.endsWith("。"));
});

test("无焦点时明确朗读“无”", () => {
  const text = buildSummary({ ...okState, focus: null });
  assert.match(text, /当前焦点记录：无/);
});

test("空结果使用独立措辞并包含 0 命中与无焦点", () => {
  const state = {
    status: "empty",
    page: 1,
    pageSize: 10,
    q: "zzz-no-such",
    category: "",
    total: 0,
    totalPages: 0,
    selectedCount: 1,
    focus: null,
  };
  const text = buildEmptySummary(state);
  assert.match(text, /分页结果摘要：空结果/);
  assert.match(text, /关键词“zzz-no-such”/);
  assert.match(text, /命中 0 条/);
  assert.match(text, /已选 1 项/);
  assert.match(text, /无当前焦点记录/);
  assert.doesNotMatch(text, /翻页失败/);

  const announcement = buildAnnouncement(state);
  assert.equal(announcement.kind, "empty");
  assert.equal(announcement.tone, "polite");
  assert.equal(announcement.text, text);
});

test("失败摘要区分于空结果并复述被保留的原页状态", () => {
  const state = { ...okState, status: "error", page: 3, total: 8, totalPages: 1 };
  const text = buildErrorSummary(state, {
    requestedPage: 5,
    message: "模拟翻页失败",
  });
  assert.match(text, /分页结果摘要：翻页失败/);
  assert.match(text, /无法加载第 5 页：模拟翻页失败/);
  assert.match(text, /已保留在第 3 页/);
  assert.match(text, /筛选命中 8 条/);
  assert.match(text, /已选 2 项/);
  assert.match(text, /REC-0004/);
  assert.doesNotMatch(text, /空结果/);

  const announcement = buildAnnouncement(state, { requestedPage: 5, message: "模拟翻页失败" });
  assert.equal(announcement.kind, "error");
  assert.equal(announcement.tone, "assertive");
});

test("首次加载即失败时不编造总页数", () => {
  const state = {
    status: "error",
    page: 1,
    pageSize: 10,
    q: "",
    category: "",
    total: 0,
    totalPages: 0,
    items: [],
    selectedCount: 0,
    focus: null,
  };
  const text = buildErrorSummary(state, { requestedPage: 1, message: "连接被拒绝" });
  assert.match(text, /加载失败/);
  assert.match(text, /尚未取得列表结果/);
  assert.doesNotMatch(text, /共 0 页/);
});

test("filterDescription 对空条件返回空串", () => {
  assert.equal(filterDescription({ q: "  ", category: "" }), "");
  assert.equal(filterDescription({ q: "a", category: "b" }), "关键词“a”、分类“b”");
});
