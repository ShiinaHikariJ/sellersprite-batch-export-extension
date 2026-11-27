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
