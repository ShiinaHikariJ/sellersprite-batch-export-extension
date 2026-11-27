const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "dashboard.js"), "utf8");

function harness(stopResponse) {
  const elements = new Map();
  class Element {
    constructor(id = "") {
      this.id = id;
      this.value = "";
      this.checked = false;
      this.disabled = false;
      this.listeners = {};
      this.children = [];
    }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    removeAttribute(name) { if (name === "value") this.value = undefined; }
  }
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element(id));
      return elements.get(id);
    },
    createElement() { return new Element(); },
  };
  const data = { draft: { keywords: "smart light bar", start: "2025-01", end: "2025-01", recent: false } };
  const taskId = "export-task:2025-01|smart light bar";
  data[taskId] = { status: "processing" };
  let reloads = 0;
  const messages = [];
  const chrome = {
    storage: { local: {
      async get(keys) {
        if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, data[key]]));
        return { [keys]: data[keys] };
      },
      async set(values) { Object.assign(data, values); },
      async remove(key) { delete data[key]; },
    } },
    tabs: {
      async query() { return [{ id: 7, url: "https://www.sellersprite.com/v3/competitor-lookup" }]; },
      async sendMessage(id, message) {
        messages.push(message.type);
        if (message.type === "ping") return { busy: true, task: { id: taskId } };
        if (message.type === "stopTask") return stopResponse;
      },
      async reload() { reloads++; },
    },
    runtime: { onMessage: { addListener() {} } },
  };
  const context = vm.createContext({
    document, chrome, setTimeout, URL, Date, console,
    stopDownloadFlow: () => false,
    closeExportTab: async () => {},
    prepareDownloadBatch: async () => ({}),
    runDownloads: async () => {},
  });
  vm.runInContext(source, context);
  return { elements, data, messages, reloads: () => reloads, taskId, context };
}

test("新内容脚本收到终止命令后不刷新标签页", async () => {
  const ui = harness({ stopped: true });
  await ui.elements.get("stop").listeners.click();
  assert.deepEqual(ui.messages, ["ping", "stopTask"]);
  assert.equal(ui.reloads(), 0);
});

test("旧内容脚本不支持终止时刷新标签页，并释放处理中记录", async () => {
  const ui = harness(undefined);
  await ui.elements.get("stop").listeners.click();
  assert.deepEqual(ui.messages, ["ping", "stopTask"]);
  assert.equal(ui.reloads(), 1);
  assert.equal(ui.data[ui.taskId].status, "stopped");
});

test("等待旧任务时进度条进入活动状态，终止后退出等待", async () => {
  const ui = harness({ stopped: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const run = ui.elements.get("precheck").listeners.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ui.elements.get("progress").value, undefined);
  assert.match(ui.elements.get("status").textContent, /已等待 1 秒/);
  await ui.elements.get("stop").listeners.click();
  await run;
  assert.match(ui.elements.get("status").textContent, /已终止/);
});

test("已在后台核对的导出可以标记为已提交，避免重复提交", async () => {
  const ui = harness({ stopped: true });
  ui.data[ui.taskId] = { status: "uncertain" };
  await new Promise((resolve) => setTimeout(resolve, 0));
  const row = ui.elements.get("tasks").children[0];
  const confirm = row.children.find((element) => element.textContent === "确认已提交");
  assert.ok(confirm);
  await confirm.listeners.click();
  assert.equal(ui.data[ui.taskId].status, "submitted");
});

test("怀疑旧文件不完整时可将单项重新排队", async () => {
  const ui = harness({ stopped: true });
  ui.data[ui.taskId] = { status: "submitted" };
  await new Promise((resolve) => setTimeout(resolve, 0));
  const row = ui.elements.get("tasks").children[0];
  const redo = row.children.find((element) => element.textContent === "重新排队");
  assert.ok(redo);
  await redo.listeners.click();
  assert.equal(ui.data[ui.taskId], undefined);
});

test("品牌和变体生成独立任务，同时保留旧设置的记录编号", () => {
  const ui = harness({ stopped: true });
  assert.equal(vm.runInContext('taskId("2025-01", "smart light bar")', ui.context), ui.taskId);
  const branded = vm.runInContext('taskId("2025-01", "smart light bar", "Govee", false)', ui.context);
  const variants = vm.runInContext('taskId("2025-01", "smart light bar", "", true)', ui.context);
  assert.notEqual(branded, ui.taskId);
  assert.notEqual(variants, ui.taskId);
  assert.notEqual(branded, variants);
});

test("仅品牌输入会按月份生成任务", async () => {
  const ui = harness({ stopped: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  ui.elements.get("keywords").value = "";
  ui.elements.get("brand").value = "Govee";
  ui.elements.get("include-variants").checked = true;
  const tasks = vm.runInContext("buildTasks()", ui.context);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].keyword, "");
  assert.equal(tasks[0].brand, "Govee");
  assert.equal(tasks[0].includeVariants, true);
});

test("横排关键词合为一次查询，换行生成独立任务", async () => {
  const ui = harness({ stopped: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  ui.elements.get("keywords").value = "smart light bar | TV light bar | smart light bar\nrgb light bar";
  ui.elements.get("start-month").value = "2025-01";
  ui.elements.get("end-month").value = "2025-02";
  const tasks = vm.runInContext("buildTasks()", ui.context);
  assert.equal(tasks.length, 4);
  assert.deepEqual(Array.from(tasks[0].keywords), ["smart light bar", "TV light bar"]);
  assert.equal(tasks[0].keyword, "smart light bar | TV light bar");
  assert.deepEqual(Array.from(tasks[1].keywords), ["rgb light bar"]);
  assert.equal(tasks[1].id, "export-task:2025-01|rgb light bar");
  assert.equal(tasks[2].month, "2025-02");
});

test("网页每次最多接受一行二十个关键词", async () => {
  const ui = harness({ stopped: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  ui.elements.get("keywords").value = Array.from({ length: 21 }, (_, i) => `keyword ${i}`).join("|");
  assert.throws(() => vm.runInContext("buildTasks()", ui.context), /最多填写 20 个关键词/);
});
