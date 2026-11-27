const LOOKUP_URL = "https://www.sellersprite.com/v3/competitor-lookup";
const RECENT = "最近30天";
const RECORD_PREFIX = "export-task:";

const keywordsField = document.getElementById("keywords");
const brandField = document.getElementById("brand");
const variantsField = document.getElementById("include-variants");
const startField = document.getElementById("start-month");
const endField = document.getElementById("end-month");
const recentField = document.getElementById("include-recent");
const statusField = document.getElementById("status");
const summaryField = document.getElementById("summary");
const progressField = document.getElementById("progress");
const tasksField = document.getElementById("tasks");
const precheckButton = document.getElementById("precheck");
const startButton = document.getElementById("start");
const pauseButton = document.getElementById("pause");
const stopButton = document.getElementById("stop");
const folderField = document.getElementById("download-folder");
const resumeDownloadsButton = document.getElementById("resume-downloads");

let running = false;
let pauseRequested = false;
let stopRequested = false;
let activeTaskId = null;
let activeTabId = null;
let waitingForTab = false;
let taskFraction = 0;

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function taskId(month, keyword, brand = "", includeVariants = false) {
  const period = month === RECENT ? `${RECENT}-${localDate()}` : month;
  const legacy = `${RECORD_PREFIX}${period}|${keyword.toLowerCase()}`;
  return !brand && !includeVariants ? legacy :
    `${legacy}|brand:${encodeURIComponent(brand.toLowerCase())}|variants:${includeVariants ? 1 : 0}`;
}

function taskDescription(task) {
  return `${task.month} · ${task.keyword || "仅品牌"}${task.brand ? ` · 品牌 ${task.brand}` : ""}${task.includeVariants ? " · 含变体" : ""}`;
}

function parseKeywordGroups(raw) {
  const groups = [];
  const seenGroups = new Set();
  for (const line of raw.split(/\r?\n|\r/)) {
    const seen = new Set();
    const keywords = [];
    for (const value of line.split(/[\t|,，;；]+/)) {
      const keyword = value.trim();
      if (keyword && !seen.has(keyword.toLowerCase())) {
        keywords.push(keyword);
        seen.add(keyword.toLowerCase());
      }
    }
    if (keywords.length > 20) throw new Error("同一行最多填写 20 个关键词。");
    const signature = keywords.map((keyword) => keyword.toLowerCase()).join("|");
    if (keywords.length && !seenGroups.has(signature)) {
      groups.push(keywords);
      seenGroups.add(signature);
    }
  }
  return groups;
}

function monthNumber(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error("月份格式应为 YYYY-MM。");
  const [year, month] = value.split("-").map(Number);
  return year * 12 + month - 1;
}

function buildTasks() {
  const brand = brandField.value.trim();
  const includeVariants = variantsField.checked;
  const groups = parseKeywordGroups(keywordsField.value);
  if (!groups.length && !brand) throw new Error("请至少填写关键词或品牌。");
  if (!groups.length) groups.push([]);
  const months = [];
  if (startField.value || endField.value) {
    if (!startField.value || !endField.value) throw new Error("开始月份和结束月份都需要填写。");
    const first = monthNumber(startField.value);
    const last = monthNumber(endField.value);
    if (first > last) throw new Error("开始月份不能晚于结束月份。");
    for (let number = first; number <= last; number++) {
      months.push(`${Math.floor(number / 12)}-${String(number % 12 + 1).padStart(2, "0")}`);
    }
  }
  if (recentField.checked) months.push(RECENT);
  if (!months.length) throw new Error("请选择月份范围，或勾选最近30天。");
  return months.flatMap((month) => groups.map((keywords) => ({
    month, keywords, keyword: keywords.join(" | "), brand, includeVariants,
    id: taskId(month, keywords.join(" | "), brand, includeVariants),
  })));
}

function setStatus(message) {
  statusField.textContent = message;
}

async function saveDraft() {
  await chrome.storage.local.set({ draft: {
    keywords: keywordsField.value,
    brand: brandField.value,
    includeVariants: variantsField.checked,
    start: startField.value,
    end: endField.value,
    recent: recentField.checked,
    folder: folderField.value,
  } });
}

async function getRecord(id) {
  return (await chrome.storage.local.get(id))[id];
}

async function putRecord(id, status, detail = "") {
  await chrome.storage.local.set({ [id]: { status, detail, updatedAt: new Date().toISOString() } });
}

async function renderTasks(tasks) {
  const records = await chrome.storage.local.get(tasks.map((task) => task.id));
  tasksField.replaceChildren();
  const done = tasks.filter((task) => ["submitted", "no_results"].includes(records[task.id]?.status)).length;
  progressField.max = Math.max(tasks.length, 1);
  progressField.value = Math.min(tasks.length, done + (running && activeTaskId ? taskFraction : 0));
  if (running && waitingForTab) progressField.removeAttribute("value");
  summaryField.textContent = `共 ${tasks.length} 项 · 已完成 ${done} 项${running && activeTaskId ? " · 正在处理 1 项" : ""}`;

  const labels = {
    submitted: "已提交",
    no_results: "无结果",
    processing: "正在处理",
    uncertain: "提交状态待核对",
    failed: "未完成",
    stopped: "已终止",
  };
  for (const task of tasks) {
    const row = document.createElement("div");
    row.className = "task-row";
    const name = document.createElement("span");
    name.className = "task-name";
    name.textContent = taskDescription(task);
    const state = document.createElement("span");
    const record = records[task.id];
    state.className = `task-state ${record?.status || ""}`;
    state.textContent = record ? labels[record.status] || record.status : "待处理";
    row.append(name, state);
    if (["uncertain", "processing"].includes(record?.status) && !running) {
      if (record.status === "uncertain") {
        const confirm = document.createElement("button");
        confirm.className = "retry";
        confirm.type = "button";
        confirm.textContent = "确认已提交";
        confirm.title = "仅在卖家精灵「我的导出」已看到这一项时点击";
        confirm.addEventListener("click", async () => {
          await putRecord(task.id, "submitted", "已在「我的导出」人工确认");
          await renderTasks(tasks);
          setStatus(`已确认 ${taskDescription(task)} 提交成功。点击开始可继续剩余项目。`);
        });
        row.append(confirm);
      }
      const retry = document.createElement("button");
      retry.className = "retry";
      retry.type = "button";
      retry.textContent = "核对后重试";
      retry.title = "先到卖家精灵「我的导出」确认没有这项任务，再重新排队";
      retry.addEventListener("click", async () => {
        await chrome.storage.local.remove(task.id);
        await renderTasks(tasks);
      });
      row.append(retry);
    }
    if (record?.status === "submitted" && !running) {
      const redo = document.createElement("button");
      redo.className = "retry";
      redo.type = "button";
      redo.textContent = "重新排队";
      redo.title = "仅在导出文件不完整时使用；再次点击开始会重新提交这一项";
      redo.addEventListener("click", async () => {
        await chrome.storage.local.remove(task.id);
        await renderTasks(tasks);
        setStatus(`已将 ${taskDescription(task)} 重新排队。再次点击开始会重新查询并提交导出。`);
      });
      row.append(redo);
    }
    tasksField.append(row);
  }
}

async function findLookupTab() {
  const tabs = await chrome.tabs.query({ url: "https://www.sellersprite.com/*" });
  const lookup = tabs.find((tab) => tab.url?.includes("/v3/competitor-lookup"));
  if (lookup) return lookup;
  await chrome.tabs.create({ url: LOOKUP_URL, active: true });
  setStatus("已打开卖家精灵查竞品页面。请确认已登录，返回本页后再次点击开始。");
  return null;
}

async function ensureContentScript(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "ping" });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return await chrome.tabs.sendMessage(tabId, { type: "ping" });
  }
}

async function waitForIdle(tabId) {
  waitingForTab = true;
  progressField.removeAttribute("value");
  for (let second = 0; second < 300; second++) {
    if (pauseRequested || stopRequested) return null;
    const state = await chrome.tabs.sendMessage(tabId, { type: "ping" });
    if (pauseRequested || stopRequested) return null;
    if (!state?.busy) {
      waitingForTab = false;
      return state?.lastResult;
    }
    activeTaskId = state.task?.id || null;
    setStatus(`${state.stage || "查竞品标签页正在完成上一项任务"}（已等待 ${second + 1} 秒；可点「立即终止」）`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  waitingForTab = false;
  throw new Error("上一项任务仍在运行。请保持查竞品标签页打开，稍后再试。");
}

function toggleControls(active) {
  running = active;
  precheckButton.disabled = active;
  startButton.disabled = active;
  pauseButton.disabled = !active;
  stopButton.disabled = false;
  resumeDownloadsButton.disabled = active;
  document.getElementById("show-history").disabled = active;
  document.getElementById("download-selected").disabled = active;
  for (const field of [keywordsField, brandField, variantsField, startField, endField, recentField]) field.disabled = active;
  folderField.disabled = active;
}

async function run(precheck) {
  if (running) return;
  let tasks;
  try {
    tasks = buildTasks();
    await saveDraft();
    await renderTasks(tasks);
  } catch (error) {
    setStatus(error.message);
    return;
  }

  let tab;
  try {
    tab = await findLookupTab();
  } catch (error) {
    setStatus(`无法查找卖家精灵标签页：${error.message}`);
    return;
  }
  if (!tab) return;
  let tabState;
  try {
    tabState = await ensureContentScript(tab.id);
  } catch (error) {
    setStatus(`无法连接查竞品标签页：${error.message}`);
    return;
  }

  pauseRequested = false;
  stopRequested = false;
  activeTabId = tab.id;
  toggleControls(true);
  const queue = precheck ? tasks.slice(0, 1) : tasks;
  try {
    const downloadBatch = precheck ? null : await prepareDownloadBatch(tasks, folderField.value);
    if (tabState?.busy) {
      const previous = await waitForIdle(tab.id);
      if (stopRequested || pauseRequested) {
        setStatus(stopRequested ? "已终止。再次点击开始可重新处理未提交的项。" : "已暂停。再次点击开始可继续。");
        return;
      }
      if (["failed", "uncertain", "login_required"].includes(previous?.status)) {
        throw new Error(previous.message || "上一项任务未完成，请检查查竞品页面。");
      }
    }
    for (const [index, task] of queue.entries()) {
      if (pauseRequested || stopRequested) break;
      const record = await getRecord(task.id);
      if (!precheck && ["submitted", "no_results", "processing", "uncertain"].includes(record?.status)) {
        continue;
      }
      const state = await chrome.tabs.sendMessage(tab.id, { type: "ping" });
      if (state?.busy) {
        const previous = await waitForIdle(tab.id);
        if (stopRequested || pauseRequested) break;
        if (["failed", "uncertain", "login_required"].includes(previous?.status)) {
          throw new Error(previous.message || "上一项任务未完成，请先核对。");
        }
      }
      if (!precheck && ["submitted", "no_results", "processing", "uncertain"].includes((await getRecord(task.id))?.status)) continue;
      activeTaskId = task.id;
      taskFraction = 0.08;
      if (!precheck) await putRecord(task.id, "processing");
      setStatus(`[${index + 1}/${queue.length}] 正在查询 ${taskDescription(task)}`);
      await renderTasks(tasks);
      let response;
      let dispatched = false;
      try {
        dispatched = true;
        response = await chrome.tabs.sendMessage(tab.id, {
          type: "runTask", task, precheck,
        });
        if (response?.status === "busy") {
          dispatched = false;
          if (!precheck) await chrome.storage.local.remove(task.id);
          const previous = await waitForIdle(tab.id);
          if (stopRequested) break;
          if (["failed", "uncertain", "login_required"].includes(previous?.status)) {
            throw new Error(previous.message || "上一项任务未完成。");
          }
          if (pauseRequested) break;
          if (!precheck) await putRecord(task.id, "processing");
          dispatched = true;
          response = await chrome.tabs.sendMessage(tab.id, { type: "runTask", task, precheck });
        }
      } catch (error) {
        if (!precheck && dispatched && (await getRecord(task.id))?.status === "processing") {
          await putRecord(task.id, stopRequested ? "stopped" : "uncertain", stopRequested ? "用户已终止" : "标签页连接中断，请到「我的导出」核对");
        }
        throw new Error(`标签页连接中断：${error.message}`);
      }
      if (!response) throw new Error("查竞品标签页没有返回结果。");
      if (response.status === "busy") {
        if (!precheck) await chrome.storage.local.remove(task.id);
        throw new Error("查竞品标签页仍在处理另一项任务，请稍后继续。");
      }
      if (response.status === "stopped") {
        stopRequested = true;
        break;
      }
      if (response.status === "failed" || response.status === "uncertain" || response.status === "login_required") {
        throw new Error(response.status === "uncertain"
          ? `${response.message || "提交状态待核对。"} 若「我的导出」已有这项记录，请点击该行「确认已提交」后继续。`
          : response.message || "查询未完成。");
      }
      if (precheck) {
        setStatus(`预检查通过：${taskDescription(task)}，查询到 ${response.count} 条；未点击导出。`);
      } else if (response.status === "no_results") {
        setStatus(`${taskDescription(task)} 无结果，继续下一项。`);
      } else {
        setStatus(`已提交 ${taskDescription(task)}，继续下一项。`);
      }
      activeTaskId = null;
      taskFraction = 0;
      await renderTasks(tasks);
    }
    if (stopRequested) setStatus("已终止。未提交的项可以再次开始；若显示「提交状态待核对」，请先检查「我的导出」。");
    else if (pauseRequested) setStatus("已完成当前项并暂停。再次点击开始可继续。");
    else if (!precheck) await runDownloads(tasks, downloadBatch);
  } catch (error) {
    setStatus(stopRequested ? "已终止。若刚点击过导出，请先到「我的导出」核对。" : error.message);
  } finally {
    activeTaskId = null;
    taskFraction = 0;
    activeTabId = null;
    waitingForTab = false;
    toggleControls(false);
    await renderTasks(tasks);
    await closeExportTab();
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "taskProgress" && message.taskId === activeTaskId) {
    setStatus(message.text);
    if (message.text.includes("正在选择")) taskFraction = 0.15;
    else if (message.text.includes("等待查询结果")) {
      const seconds = Number(message.text.match(/（(\d+) 秒）/)?.[1] || 0);
      taskFraction = Math.min(0.72, 0.25 + seconds / 360);
    } else if (message.text.includes("查询完成")) taskFraction = 0.78;
    else if (message.text.includes("正在提交")) taskFraction = 0.92;
    renderTasks(buildTasks()).catch(() => {});
  }
});

document.getElementById("open-site").addEventListener("click", () => chrome.tabs.create({ url: LOOKUP_URL }));
precheckButton.addEventListener("click", () => run(true));
startButton.addEventListener("click", () => run(false));
pauseButton.addEventListener("click", () => {
  pauseRequested = true;
  pauseButton.disabled = true;
  setStatus("当前项完成后暂停……");
});
stopButton.addEventListener("click", async () => {
  stopRequested = true;
  pauseRequested = false;
  stopButton.disabled = true;
  setStatus("正在终止当前任务……");
  try {
    if (stopDownloadFlow()) {
      setStatus("已停止等待和下载。再次点击「继续下载已提交文件」可接着处理。");
      return;
    }
    const tabId = activeTabId ?? (await chrome.tabs.query({ url: "https://www.sellersprite.com/*" }))
      .find((tab) => tab.url?.includes("/v3/competitor-lookup"))?.id;
    if (tabId === undefined) {
      setStatus("已停止队列；没有打开的查竞品标签页。");
      return;
    }
    let state;
    try { state = await chrome.tabs.sendMessage(tabId, { type: "ping" }); }
    catch { state = null; }
    if (!state?.busy) {
      setStatus("已停止队列；查竞品标签页目前没有运行中的任务。");
      return;
    }
    const response = await chrome.tabs.sendMessage(tabId, { type: "stopTask" }).catch(() => null);
    if (response?.stopped) {
      setStatus("已发出终止命令，当前查询会停止；若刚点击过导出，请先核对「我的导出」。");
    } else {
      await chrome.tabs.reload(tabId);
      const recordId = state.task?.id;
      if (recordId && (await getRecord(recordId))?.status === "processing") await putRecord(recordId, "stopped", "已强制刷新查竞品标签页");
      setStatus("旧版任务不支持终止，已刷新查竞品标签页强制停止。若刚点击过导出，请先核对「我的导出」。");
    }
  } catch (error) {
    setStatus(`终止失败：${error.message}`);
  } finally {
    stopButton.disabled = false;
    try { await renderTasks(buildTasks()); } catch { /* Incomplete form. */ }
  }
});
for (const element of [keywordsField, brandField, variantsField, startField, endField, recentField, folderField]) {
  element.addEventListener("input", saveDraft);
  element.addEventListener("change", saveDraft);
}

(async () => {
  const { draft } = await chrome.storage.local.get("draft");
  if (!draft) return;
  keywordsField.value = draft.keywords || "";
  brandField.value = draft.brand || "";
  variantsField.checked = Boolean(draft.includeVariants);
  startField.value = draft.start || "";
  endField.value = draft.end || "";
  recentField.checked = Boolean(draft.recent);
  folderField.value = draft.folder || `卖家精灵批量导出/${localDate()}`;
  try { await renderTasks(buildTasks()); } catch { /* Wait for complete input. */ }
})();
if (!folderField.value) folderField.value = `卖家精灵批量导出/${localDate()}`;
