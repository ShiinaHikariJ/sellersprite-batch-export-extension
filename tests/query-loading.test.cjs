const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const original = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8");
const source = original.replace(
  "  chrome.runtime.onMessage.addListener((message, sender, respond) => {",
  "  globalThis.__test = { query, urlKeywordsMatch };\n  chrome.runtime.onMessage.addListener((message, sender, respond) => {",
);

function harness(maskUntil, resetVariants = false, initialMaskUntil = 0) {
  let now = 0;
  let clickAt = null;
  let clicks = 0;
  class FakeDate extends Date { static now() { return now; } }
  class FakeInput {
    constructor(value, placeholder = "") { this._value = value; this.placeholder = placeholder; }
    get value() { return this._value; }
    set value(value) { this._value = value; }
    dispatchEvent() {}
    getClientRects() { return [{}]; }
  }
  const month = new FakeInput("2025-01");
  const keyword = new FakeInput("old keyword", "关键词");
  const brand = new FakeInput("", "品牌 如:Anker");
  const checkbox = { checked: false, matches: () => true, click() { this.checked = !this.checked; } };
  const checkboxLabel = {
    textContent: "展示所有变体",
    querySelectorAll(selector) { return selector === 'input[type="checkbox"]' ? [checkbox] : []; },
    getClientRects: () => [{}],
  };
  const countLabel = {
    textContent: "搜索结果数: 70", innerText: "搜索结果数: 70",
    querySelectorAll: () => [], getClientRects: () => [{}],
  };
  const mask = {
    getClientRects: () => clickAt === null
      ? now < initialMaskUntil ? [{}] : []
      : now - clickAt < maskUntil ? [{}] : [],
    getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
    contains: () => false,
  };
  const table = {
    get innerText() { return clickAt === null || now - clickAt < 2000 ? "旧结果" : "新结果"; },
    getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
    contains: () => false,
  };
  const location = { href: "https://www.sellersprite.com/v3/competitor-lookup?keywords=old%20keyword&monthName=bsr_sales_nearly", pathname: "/v3/competitor-lookup" };
  const queryButton = {
    textContent: "立即查询", getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }),
    contains(element) { return element === this; },
    scrollIntoView() {},
    click() {
      clicks++;
      clickAt = now;
      if (resetVariants && clicks === 1) checkbox.checked = true;
      location.href = `https://www.sellersprite.com/v3/competitor-lookup?keywords=${encodeURIComponent(keyword.value)}&monthName=202501`;
    },
  };
  const document = {
    querySelector(selector) {
      if (selector === ".date-select input.el-input__inner") return month;
      if (selector.startsWith(".el-table__body-wrapper")) return table;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "input") return [keyword, brand, month];
      if (selector === "button, a") return [queryButton];
      if (selector === "label, span, div" || selector === "span, div, label") return [checkboxLabel, countLabel];
      if (selector === ".el-loading-mask") return [mask];
      return [];
    },
    elementFromPoint() { return queryButton; },
  };
  const context = vm.createContext({
    document, location, HTMLInputElement: FakeInput,
    Event: class {}, FakeDate, Date: FakeDate,
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: () => Promise.resolve() } },
    setTimeout(fn, delay) { now += delay; queueMicrotask(fn); },
    setInterval() { return 1; }, clearInterval() {}, URL, Promise,
  });
  vm.runInContext(source, context);
  return { context, elapsed: () => now, clicks: () => clicks, clickedAt: () => clickAt, brand, checkbox };
}

test("结果数和表格先出现时仍等待加载遮罩消失", async () => {
  const sample = harness(10000);
  const count = await vm.runInContext('__test.query({month:"2025-01",keyword:"smart light bars",id:"test"})', sample.context);
  assert.equal(count, 70);
  assert.ok(sample.elapsed() >= 13000);
});

test("加载遮罩一直存在时不把查询判定为完成", async () => {
  const sample = harness(Infinity);
  await assert.rejects(
    vm.runInContext('__test.query({month:"2025-01",keyword:"smart light bars",id:"test"})', sample.context),
    /未点击导出/,
  );
  assert.ok(sample.elapsed() >= 300000);
});

test("查询后变体选项被重新勾选时再次查询", async () => {
  const sample = harness(1000, true);
  const count = await vm.runInContext('__test.query({month:"2025-01",keyword:"smart light bars",id:"test"})', sample.context);
  assert.equal(count, 70);
  assert.equal(sample.clicks(), 2);
});

test("上一轮查询仍在加载时不切换并启动新查询", async () => {
  const sample = harness(1000, false, 5000);
  await vm.runInContext('__test.query({month:"2025-01",keyword:"smart light bars",id:"test"})', sample.context);
  assert.ok(sample.clickedAt() >= 5000);
});

test("品牌和变体设置会写入网页并保持勾选", async () => {
  const sample = harness(1000);
  const count = await vm.runInContext('__test.query({month:"2025-01",keyword:"smart light bars",brand:"Govee",includeVariants:true,id:"test"})', sample.context);
  assert.equal(count, 70);
  assert.equal(sample.brand.value, "Govee");
  assert.equal(sample.checkbox.checked, true);
});

test("仅品牌查询允许空关键词", async () => {
  const sample = harness(1000);
  const count = await vm.runInContext('__test.query({month:"2025-01",keyword:"",brand:"Govee",includeVariants:false,id:"test"})', sample.context);
  assert.equal(count, 70);
  assert.equal(sample.brand.value, "Govee");
});

test("多关键词网址须包含完整的同次查询词组", () => {
  const sample = harness(0);
  assert.equal(vm.runInContext('__test.urlKeywordsMatch("smart light bar,tv light bar", ["smart light bar", "TV light bar"])', sample.context), true);
  assert.equal(vm.runInContext('__test.urlKeywordsMatch("[\\"smart light bar\\",\\"tv light bar\\"]", ["smart light bar", "TV light bar"])', sample.context), true);
  assert.equal(vm.runInContext('__test.urlKeywordsMatch("smart light bar", ["smart light bar", "TV light bar"])', sample.context), false);
});
