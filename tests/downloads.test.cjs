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

test("旧版只记录第一页时排除开始前和同一分钟的历史文件", () => {
  const { context } = harness();
  context.sample = {
    batch: { startedAt: new Date(2026, 10, 27, 16, 1, 30).toISOString() },
    baseline: new Set(),
  };
  assert.equal(vm.runInContext('newBatchRow({name:"a",createdAt:"2026-11-27 16:00"},sample.batch,sample.baseline)', context), false);
  assert.equal(vm.runInContext('newBatchRow({name:"a",createdAt:"2026-11-27 16:01"},sample.batch,sample.baseline)', context), false);
  assert.equal(vm.runInContext('newBatchRow({name:"a",createdAt:"2026-11-27 16:02"},sample.batch,sample.baseline)', context), true);
  context.sample.batch.baselineComplete = true;
  assert.equal(vm.runInContext('newBatchRow({name:"a",createdAt:"2026-11-27 16:01"},sample.batch,sample.baseline)', context), true);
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

test("扫描第二页后能回到第二页下载第 11 条", async () => {
  const page0 = "https://www.sellersprite.com/v2/export-log";
  const page1 = `${page0}?startIndex=10&pageSize=10`;
  const tab = { id: 7, url: page0, status: "complete" };
  const updates = new Set();
  const downloads = {};
  const visited = [];
  const rows0 = Array.from({ length: 10 }, (_, index) => ({ name: `Competitor-US-2025.01-${100 + index}`, complete: true }));
  const rows1 = [{ name: "Competitor-US-2025.01-110", complete: true }];
  const finishNavigation = () => queueMicrotask(() => {
    tab.status = "complete";
    for (const listener of updates) listener(tab.id, { status: "complete" });
  });
  const element = { addEventListener() {} };
  const context = vm.createContext({
    document: { getElementById: () => element },
    resumeDownloadsButton: element,
    stopRequested: false,
    setStatus() {},
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      tabs: {
        async create() { return tab; },
        async get() { return tab; },
        async reload() { tab.status = "loading"; finishNavigation(); },
        async update(id, options) { tab.url = options.url; tab.status = "loading"; visited.push(tab.url); finishNavigation(); },
        onUpdated: { addListener(fn) { updates.add(fn); }, removeListener(fn) { updates.delete(fn); } },
        async sendMessage(id, message) {
          if (message.type === "readExportPage") {
            return { items: tab.url === page0 ? rows0 : rows1, nextUrl: tab.url === page0 ? page1 : null, pageUrl: tab.url };
          }
          if (message.type === "downloadExport") {
            assert.equal(tab.url, page1);
            assert.equal(message.name, rows1[0].name);
            queueMicrotask(() => {
              downloads.determine({ id: 12, filename: "source.xlsx" }, () => {});
              downloads.changed({ id: 12, state: { current: "complete" } });
            });
            return { clicked: true };
          }
          throw new Error(`Unexpected message: ${message.type}`);
        },
      },
      scripting: { async executeScript() {} },
      downloads: {
        onCreated: { addListener(fn) { downloads.created = fn; } },
        onDeterminingFilename: { addListener(fn) { downloads.determine = fn; } },
        onChanged: { addListener(fn) { downloads.changed = fn; } },
      },
    },
    RECENT: "最近30天",
    URL, setTimeout, clearTimeout, setInterval, clearInterval, Date, console,
  });
  vm.runInContext(source, context);
  const rows = await vm.runInContext("scanExportRows()", context);
  assert.equal(rows.length, 11);
  assert.equal(rows[10].pageUrl, page1);
  assert.deepEqual(visited, [page1]);
  const saved = await vm.runInContext('downloadOne(sampleRow, "卖家精灵/测试")', Object.assign(context, { sampleRow: rows[10] }));
  assert.equal(saved, `卖家精灵/测试/${rows1[0].name}.xlsx`);
});

function scanHarness(pages) {
  const { context } = harness();
  const firstUrl = "https://www.sellersprite.com/v2/export-log";
  context.activeUrl = firstUrl;
  context.testVisited = [];
  context.stopRequested = false;
  context.setStatus = () => {};
  context.chrome.tabs = { async sendMessage() { return pages[context.activeUrl]; } };
  vm.runInContext(`ensureExportTab = async () => 7;
    navigateExportTab = async (_tabId, url) => { activeUrl = url; testVisited.push(url); };`, context);
  return { context, firstUrl };
}

test("最后跳到空白页时结束扫描，保留已找到的记录", async () => {
  const first = "https://www.sellersprite.com/v2/export-log";
  const empty = `${first}?startIndex=10&pageSize=10`;
  const beyond = `${first}?startIndex=20&pageSize=10`;
  const { context } = scanHarness({
    [first]: { items: [{ name: "Competitor-US-2025.01-100" }], rawCount: 10, nextUrl: empty, pageUrl: first },
    [empty]: { items: [], rawCount: 0, nextUrl: beyond, pageUrl: empty },
  });
  const rows = await vm.runInContext("scanExportRows()", context);
  assert.equal(rows.length, 1);
  assert.deepEqual(Array.from(context.testVisited), [first, empty]);
});

test("自动下载扫描遇到早于本批次的记录就停止", async () => {
  const first = "https://www.sellersprite.com/v2/export-log";
  const older = `${first}?startIndex=10&pageSize=10`;
  const { context } = scanHarness({
    [first]: { items: [{ name: "Competitor-US-2025.01-100" }], rawCount: 10, oldestCreatedAt: "2026-11-27 15:59", nextUrl: older, pageUrl: first },
  });
  context.sampleSince = new Date(2026, 10, 27, 16, 0, 0).toISOString();
  const rows = await vm.runInContext("scanExportRows({since:sampleSince})", context);
  assert.equal(rows.length, 1);
  assert.deepEqual(Array.from(context.testVisited), [first]);
});

test("下载已勾选的历史记录时找到目标就停止翻页", async () => {
  const first = "https://www.sellersprite.com/v2/export-log";
  const later = `${first}?startIndex=10&pageSize=10`;
  const name = "Competitor-US-2025.01-100";
  const { context } = scanHarness({
    [first]: { items: [{ name }], rawCount: 10, nextUrl: later, pageUrl: first },
  });
  context.sampleNames = new Set([name]);
  const rows = await vm.runInContext("scanExportRows({wantedNames:sampleNames})", context);
  assert.equal(rows.length, 1);
  assert.deepEqual(Array.from(context.testVisited), [first]);
});

test("开始前导出列表读取失败仍创建批次并继续查询", async () => {
  const { context } = harness();
  let saved;
  context.stopRequested = false;
  context.setStatus = () => {};
  context.chrome.storage = { local: {
    async get() { return {}; },
    async set(value) { saved = value.downloadBatch; },
  } };
  vm.runInContext('scanExportRows = async () => { throw new Error("导出列表没有加载。"); };', context);
  const batch = await vm.runInContext('prepareDownloadBatch([{id:"a"}], "卖家精灵/测试")', context);
  assert.equal(batch.baselineComplete, false);
  assert.deepEqual(Array.from(batch.baseline), []);
  assert.equal(saved, batch);
});

test("下载阶段导出列表临时失败会重试", async () => {
  const { context } = harness();
  const statuses = [];
  context.stopRequested = false;
  context.setStatus = (value) => statuses.push(value);
  context.chrome.storage = { local: {
    async get() { return { a: { status: "submitted", updatedAt: "2026-11-28T08:01:00.000Z" } }; },
    async set() {},
  } };
  context.sampleBatch = { startedAt: "2026-11-28T08:00:00.000Z", baseline: [], baselineComplete: true, folder: "卖家精灵/测试", downloaded: {} };
  context.sampleTasks = [{ id: "a", month: "2025-01", keyword: "smart light bar" }];
  context.setTimeout = (callback) => { queueMicrotask(callback); return 1; };
  vm.runInContext(`let scanCalls = 0;
    scanExportRows = async () => {
      if (++scanCalls === 1) throw new Error("导出列表没有加载。");
      return [{name:"Competitor-US-2025.01-123",createdAt:"2026-11-28 16:02",complete:true,pageUrl:"https://www.sellersprite.com/v2/export-log"}];
    };
    downloadOne = async () => "卖家精灵/测试/file.xlsx";`, context);
  await vm.runInContext('runDownloads(sampleTasks, sampleBatch)', context);
  assert.equal(vm.runInContext('scanCalls', context), 2);
  assert.ok(statuses.some((value) => value.includes("15 秒后重试")));
  assert.equal(Object.keys(context.sampleBatch.downloaded).length, 1);
});
