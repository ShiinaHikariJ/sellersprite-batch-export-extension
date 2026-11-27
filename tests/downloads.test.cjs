const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "downloads.js"), "utf8");

function harness() {
  const events = {};
  const element = { addEventListener() {} };
  const context = vm.createContext({
    document: { getElementById: () => element },
    resumeDownloadsButton: element,
    chrome: { runtime: { onMessage: { addListener() {} } }, downloads: {
      onCreated: { addListener(fn) { events.created = fn; } },
      onDeterminingFilename: { addListener(fn) { events.determine = fn; } },
      onChanged: { addListener(fn) { events.changed = fn; } },
    } },
    RECENT: "最近30天",
    setTimeout, clearTimeout, Date, console,
  });
  vm.runInContext(source, context);
  return { context, events };
}

test("下载路径限定为 Chrome 下载目录下的子文件夹", () => {
  const { context } = harness();
  assert.equal(vm.runInContext('downloadFolder("卖家精灵/2025-01")', context), "卖家精灵/2025-01");
  assert.throws(() => vm.runInContext('downloadFolder("D:\\\\exports")', context), /相对路径/);
  assert.throws(() => vm.runInContext('downloadFolder("../exports")', context), /相对路径/);
});

test("Chrome 下载事件将文件路由到选定子文件夹", () => {
  const { context, events } = harness();
  vm.runInContext('pendingDownload = { name: "Competitor-US-2025.01-123", folder: "卖家精灵/测试", id: null, routed: false }', context);
  let suggestion;
  events.determine({ id: 9, filename: "C:\\Downloads\\source.csv" }, (value) => { suggestion = value; });
  assert.equal(suggestion.filename, "卖家精灵/测试/Competitor-US-2025.01-123.csv");
  assert.equal(suggestion.conflictAction, "uniquify");
});

test("自动下载的文件名包含关键词和品牌，并清理 Windows 禁用字符", () => {
  const { context, events } = harness();
  const base = vm.runInContext(`taskFileBase(
    {name:"Competitor-US-2025.06-123"},
    {keywords:["smart light bar", "TV/light bar"], brand:"Govee:US"}
  )`, context);
  assert.equal(base, "Competitor-US-2025.06-123__关键词-smart light bar + TV_light bar__品牌-Govee_US");
  vm.runInContext(`pendingDownload = { name: ${JSON.stringify(base)}, folder: "卖家精灵/测试", id: null, routed: false }`, context);
  let suggestion;
  events.determine({ id: 12, filename: "C:\\Downloads\\source.xlsx" }, (value) => { suggestion = value; });
  assert.equal(suggestion.filename, `卖家精灵/测试/${base}.xlsx`);
});

test("只统计本次开始后新提交的任务", () => {
  const { context } = harness();
  const result = vm.runInContext(`expectedExports(
    [{id:"a",month:"2025-01"},{id:"b",month:"2025-02"}],
    {a:{status:"submitted",updatedAt:"2026-11-25T08:00:00.000Z"},b:{status:"submitted",updatedAt:"2026-11-25T09:00:00.000Z"}},
    {startedAt:"2026-11-25T08:30:00.000Z"}
  )`, context);
  assert.equal(result.get("2025-01"), undefined);
  assert.equal(result.get("2025-02"), 1);
});

test("同月导出按提交顺序对应关键词，出现额外记录则不误标", () => {
  const { context } = harness();
  const tasks = [
    { id: "a", month: "2025-06", keyword: "smart light bar" },
    { id: "b", month: "2025-06", keyword: "tv light bar" },
  ];
  const records = {
    a: { status: "submitted", updatedAt: "2026-11-27T08:01:00.000Z" },
    b: { status: "submitted", updatedAt: "2026-11-27T08:02:00.000Z" },
  };
  const batch = { startedAt: "2026-11-27T08:00:00.000Z", baseline: ["Competitor-US-2025.06-100"] };
  const rows = [
    { name: "Competitor-US-2025.06-102", createdAt: "2026-11-27 16:02" },
    { name: "Competitor-US-2025.06-101", createdAt: "2026-11-27 16:01" },
    { name: "Competitor-US-2025.06-100", createdAt: "2026-11-27 15:00" },
  ];
  context.sample = { tasks, records, batch, rows };
  const matched = vm.runInContext("matchTasksToExports(sample.tasks, sample.records, sample.batch, sample.rows)", context);
  assert.equal(matched.get("Competitor-US-2025.06-101").id, "a");
  assert.equal(matched.get("Competitor-US-2025.06-102").id, "b");
  rows.push({ name: "Competitor-US-2025.06-103", createdAt: "2026-11-27 16:03" });
  const ambiguous = vm.runInContext("matchTasksToExports(sample.tasks, sample.records, sample.batch, sample.rows)", context);
  assert.equal(ambiguous.size, 0);
});
