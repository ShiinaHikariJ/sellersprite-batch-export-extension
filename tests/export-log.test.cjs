const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "export-log.js"), "utf8");

function harness({ page = 0, disabled = false } = {}) {
  let listener;
  let clicks = 0;
  const name = `Competitor-US-2025.01-${100 + page * 10}`;
  const row = {
    innerText: `${name} 查竞品 2026-11-25 15:08 已完成`,
    querySelector(selector) {
      if (selector === 'td:last-child a.download-excel[href]') return { click() { clicks++; } };
      return null;
    },
  };
  const link = {
    href: `https://www.sellersprite.com/v2/export-log?startIndex=${(page + 1) * 10}&pageSize=10`,
    closest() { return disabled ? {} : null; },
  };
  const context = {
    document: {
      body: { innerText: "我的导出" },
      querySelectorAll(selector) { return selector === ".el-table__row, table tbody tr" ? [row] : []; },
      querySelector(selector) { return selector === '.pagination a[aria-label="Next"]' ? link : null; },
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
