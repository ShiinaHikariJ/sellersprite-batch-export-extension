const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "export-log.js"), "utf8");

test("读取已完成记录并点击对应行的下载图标", async () => {
  let listener;
  let clicks = 0;
  const button = { click() { clicks++; } };
  const cell = { querySelector() { return button; } };
  const row = {
    innerText: "Competitor-US-2025.01-123 查竞品 2026-11-25 15:08 已完成",
    querySelectorAll(selector) { return selector === "td" ? [cell] : []; },
  };
  const context = {
    document: {
      body: { innerText: "我的导出" },
      querySelectorAll() { return [row]; },
      querySelector() { return null; },
    },
    location: { pathname: "/v2/export-log" },
    chrome: { runtime: {
      onMessage: { addListener(fn) { listener = fn; } },
      sendMessage() { return Promise.resolve(); },
    } },
    setTimeout, Date, Promise,
  };
  vm.runInNewContext(source, context);
  const items = await new Promise((resolve) => listener({ type: "scanExports" }, null, resolve));
  assert.equal(items.items[0].name, "Competitor-US-2025.01-123");
  assert.equal(items.items[0].complete, true);
  const result = await new Promise((resolve) => listener({ type: "downloadExport", name: items.items[0].name, page: 0 }, null, resolve));
  assert.equal(result.clicked, true);
  assert.equal(clicks, 1);
});

test("超过第一页的第 11 条记录会翻页扫描并下载", async () => {
  let listener;
  let page = 0;
  let clicks = 0;
  const makeRow = (number) => ({
    innerText: `Competitor-US-2025.01-${number} 查竞品 2026-11-25 15:08 已完成`,
    querySelectorAll(selector) {
      return selector === "td" ? [{ querySelector() { return { click() { clicks++; } }; } }] : [];
    },
  });
  const pages = [Array.from({ length: 10 }, (_, index) => makeRow(100 + index)), [makeRow(110)]];
  const pageButton = (direction) => ({
    get disabled() { return direction === "next" ? page === 1 : page === 0; },
    classList: { contains: () => false },
    click() { page += direction === "next" ? 1 : -1; },
  });
  const context = {
    document: {
      body: { innerText: "我的导出" },
      querySelectorAll() { return pages[page]; },
      querySelector(selector) {
        if (selector.endsWith(".btn-next")) return pageButton("next");
        if (selector.endsWith(".btn-prev")) return pageButton("prev");
        return null;
      },
    },
    location: { pathname: "/v2/export-log" },
    chrome: { runtime: {
      onMessage: { addListener(fn) { listener = fn; } },
      sendMessage() { return Promise.resolve(); },
    } },
    setTimeout, Date, Promise,
  };
  vm.runInNewContext(source, context);
  const scanned = await new Promise((resolve) => listener({ type: "scanExports" }, null, resolve));
  assert.equal(scanned.items.length, 11);
  assert.equal(scanned.items.find((item) => item.name.endsWith("-110")).page, 1);
  const result = await new Promise((resolve) => listener({ type: "downloadExport", name: "Competitor-US-2025.01-110", page: 1 }, null, resolve));
  assert.equal(result.clicked, true);
  assert.equal(page, 1);
  assert.equal(clicks, 1);
});
