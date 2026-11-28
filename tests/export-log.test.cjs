const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "export-log.js"), "utf8");

function harness({ page = 0, disabled = false, empty = false, otherSource = false, alternateTable = false } = {}) {
  let listener;
  let clicks = 0;
  const name = `Competitor-US-2025.01-${100 + page * 10}`;
  const row = {
    innerText: `${otherSource ? "Other-Export-123 其他来源" : `${name} 查竞品`} 2026-11-25 15:08 已完成`,
    querySelector(selector) {
      if (selector.includes('a.download-excel[href]')) return { click() { clicks++; } };
      return null;
    },
  };
  const nameElement = { innerText: name, parentElement: row };
  const link = {
    href: `https://www.sellersprite.com/v2/export-log?startIndex=${(page + 1) * 10}&pageSize=10`,
    closest() { return disabled ? {} : null; },
  };
  const context = {
    document: {
      body: { innerText: empty ? "当前暂无导出记录！" : alternateTable ? row.innerText : "我的导出" },
      querySelectorAll(selector) {
        if (selector === "*" && alternateTable) return [nameElement];
        return selector.includes(".el-table__row") && !alternateTable && !empty ? [row] : [];
      },
      querySelector(selector) {
        if (selector.includes('table.table-condition-search tbody')) return empty || alternateTable ? null : {};
        return selector === '.pagination a[aria-label="Next"]' && !empty ? link : null;
      },
    },
    location: {
      pathname: "/v2/export-log",
      origin: "https://www.sellersprite.com",
      href: `https://www.sellersprite.com/v2/export-log?startIndex=${page * 10}&pageSize=10`,
    },
    chrome: { runtime: { onMessage: { addListener(fn) { listener = fn; } } } },
    URL, setTimeout, Date, Promise,
  };
  vm.runInNewContext(source, context);
  const send = (message) => new Promise((resolve) => listener(message, null, resolve));
  return { send, name, get clicks() { return clicks; } };
}

test("读取真实分页链接，并准确点击记录下载链接", async () => {
  const page = harness();
  const result = await page.send({ type: "readExportPage" });
  assert.equal(result.items[0].name, page.name);
  assert.equal(result.items[0].complete, true);
  assert.equal(result.nextUrl, "https://www.sellersprite.com/v2/export-log?startIndex=10&pageSize=10");
  assert.equal((await page.send({ type: "downloadExport", name: page.name })).clicked, true);
  assert.equal(page.clicks, 1);
});

test("最后一页的下一页控件禁用时停止扫描", async () => {
  const page = harness({ page: 1, disabled: true });
  const result = await page.send({ type: "readExportPage" });
  assert.equal(result.nextUrl, null);
});

test("网站显示当前暂无导出记录时返回空页，不等待超时", async () => {
  const page = harness({ empty: true });
  const result = await page.send({ type: "readExportPage" });
  assert.equal(result.items.length, 0);
  assert.equal(result.rawCount, 0);
  assert.equal(result.nextUrl, null);
});

test("当前页只有其他来源记录时也能正常读取", async () => {
  const page = harness({ otherSource: true });
  const result = await page.send({ type: "readExportPage" });
  assert.equal(result.items.length, 0);
  assert.equal(result.rawCount, 1);
  assert.equal(result.oldestCreatedAt, "2026-11-25 15:08");
});

test("表格使用其他结构但已有记录时不等待超时", async () => {
  const page = harness({ alternateTable: true });
  const result = await page.send({ type: "readExportPage", timeoutMs: 1 });
  assert.equal(result.items[0].name, page.name);
  assert.equal(result.rawCount, 1);
  assert.equal((await page.send({ type: "downloadExport", name: page.name })).clicked, true);
});
