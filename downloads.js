const EXPORT_LOG_URL = "https://www.sellersprite.com/v2/export-log";
let exportTabId = null;
let downloadRunning = false;
let pendingDownload = null;

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "exportScanProgress" && downloadRunning) {
    setStatus(`正在扫描「我的导出」：第 ${message.pages} 页，已找到 ${message.count} 条查竞品记录……`);
  }
});

function downloadFolder(raw) {
  const parts = raw.replaceAll("\\", "/").split("/").map((part) => part.trim()).filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === ".." || /[<>:"|?*]/.test(part))) {
    throw new Error("下载子文件夹只能填写 Chrome 下载目录下的相对路径，不能填磁盘盘符或 ..。");
  }
  return parts.join("/");
}

function safeFilePart(value) {
  return String(value).normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "") || "未命名";
}

function taskFileBase(row, task) {
  const keywords = task.keywords?.length ? task.keywords : task.keyword ? [task.keyword] : [];
  const label = keywords.length ? `关键词-${keywords.join(" + ")}` : "仅品牌";
  const detail = safeFilePart(`${label}${task.brand ? `__品牌-${task.brand}` : ""}`);
  const limit = 170;
  const suffix = detail.length > limit ? `__${keywords.length}词` : "";
  return `${row.name}__${detail.slice(0, limit - suffix.length).replace(/[. ]+$/g, "")}${suffix}`;
}

async function waitExportTab(tabId, expectedUrl = null) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (stopRequested) throw new Error("已终止。");
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") {
      if (!tab.url?.includes("/v2/export-log")) throw new Error("「我的导出」没有打开，请确认已登录卖家精灵。");
      if (expectedUrl && tab.url !== expectedUrl) throw new Error("「我的导出」跳转到了其他页面。");
      await chrome.scripting.executeScript({ target: { tabId }, files: ["export-log.js"] });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("「我的导出」页面加载超时。");
}

async function ensureExportTab() {
  if (exportTabId !== null) {
    try { await chrome.tabs.get(exportTabId); return exportTabId; }
    catch { exportTabId = null; }
  }
  const tab = await chrome.tabs.create({ url: EXPORT_LOG_URL, active: false });
  exportTabId = tab.id;
  await waitExportTab(exportTabId);
  return exportTabId;
}

async function closeExportTab() {
  if (exportTabId === null) return;
  const tabId = exportTabId;
  exportTabId = null;
  await chrome.tabs.remove(tabId).catch(() => {});
}

async function navigateExportTab(tabId, url, refresh = false) {
  const target = new URL(url);
  if (target.origin !== "https://www.sellersprite.com" || target.pathname !== "/v2/export-log") {
    throw new Error("导出列表翻页地址无效。");
  }
  const current = await chrome.tabs.get(tabId);
  if (!refresh && current.url === target.href && current.status === "complete") {
    await waitExportTab(tabId, target.href);
    return;
  }
  let cancelNavigation;
  const loaded = new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timeout);
      clearInterval(cancelCheck);
      chrome.tabs.onUpdated.removeListener(listener);
    }
    cancelNavigation = (error) => {
      cleanup();
      reject(error);
    };
    const timeout = setTimeout(() => {
      cancelNavigation(new Error("「我的导出」翻页超时。"));
    }, 45000);
    const cancelCheck = setInterval(() => {
      if (!stopRequested) return;
      cancelNavigation(new Error("已终止。"));
    }, 150);
    function listener(updatedTabId, change) {
      if (updatedTabId !== tabId || change.status !== "complete") return;
      cleanup();
      resolve();
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
  try {
    if (current.url === target.href) await chrome.tabs.reload(tabId);
    else await chrome.tabs.update(tabId, { url: target.href });
  } catch (error) {
    cancelNavigation(error);
    await loaded;
  }
  await loaded;
  await waitExportTab(tabId, target.href);
}

async function scanExportRows({ since = null, wantedNames = null, readTimeoutMs = 30000 } = {}) {
  const tabId = await ensureExportTab();
  await navigateExportTab(tabId, EXPORT_LOG_URL, true);
  const all = new Map();
  const visited = new Set();
  const cutoffMinute = since ? batchStartedMinute({ startedAt: since }) : null;
  let url = EXPORT_LOG_URL;
  for (let page = 0; page < 30; page++) {
    if (stopRequested) throw new Error("已终止。");
    if (visited.has(url)) throw new Error("导出列表分页出现循环。");
    visited.add(url);
    if (page) await navigateExportTab(tabId, url);
    const result = await chrome.tabs.sendMessage(tabId, { type: "readExportPage", timeoutMs: readTimeoutMs });
    if (result?.error) throw new Error(result.error);
    if (!Array.isArray(result?.items) || result.pageUrl !== url) throw new Error("无法读取「我的导出」当前页。");
    for (const row of result.items) all.set(row.name, { ...row, page, pageUrl: url });
    setStatus(`正在扫描「我的导出」：第 ${page + 1} 页，已找到 ${all.size} 条查竞品记录……`);
    if (!result.nextUrl || result.rawCount === 0 ||
      (cutoffMinute && result.oldestCreatedAt && result.oldestCreatedAt < cutoffMinute) ||
      (wantedNames && [...wantedNames].every((name) => all.has(name)))) return [...all.values()];
    url = result.nextUrl;
  }
  throw new Error("导出列表超过 30 页，请缩小范围后重试。");
}

function batchKey(tasks) {
  return tasks.map((task) => task.id).join("\n");
}

async function prepareDownloadBatch(tasks, rawFolder) {
  const folder = downloadFolder(rawFolder);
  const key = batchKey(tasks);
  const { downloadBatch: old } = await chrome.storage.local.get("downloadBatch");
  if (old?.key === key) {
    old.folder = folder;
    await chrome.storage.local.set({ downloadBatch: old });
    return old;
  }
  setStatus("正在记录「我的导出」现有文件，稍后只下载本次新增的文件……");
  downloadRunning = true;
  const startedAt = new Date().toISOString();
  let rows = [];
  let baselineComplete = false;
  try {
    rows = await scanExportRows({ since: startedAt, readTimeoutMs: 10000 });
    baselineComplete = true;
  } catch (error) {
    if (stopRequested) throw error;
    setStatus(`导出列表暂时无法读取，先继续查询；提交后会重试下载。${error.message}`);
  }
  finally { downloadRunning = false; }
  const batch = {
    key, folder, startedAt,
    baseline: rows.map((row) => row.name), baselineComplete, downloaded: {},
  };
  await chrome.storage.local.set({ downloadBatch: batch });
  return batch;
}

chrome.downloads.onCreated.addListener((item) => {
  if (pendingDownload && pendingDownload.id === null) pendingDownload.id = item.id;
});

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const pending = pendingDownload;
  if (!pending || (pending.id !== null && pending.id !== item.id)) {
    suggest();
    return;
  }
  pending.id = item.id;
  const original = item.filename.split(/[\\/]/).at(-1);
  const extension = original.match(/\.(xlsx|xls|csv|zip|txt)$/i)?.[0] || ".xlsx";
  const filename = `${pending.folder}/${pending.name}${extension}`;
  pending.routed = true;
  pending.filename = filename;
  suggest({ filename, conflictAction: "uniquify" });
});

chrome.downloads.onChanged.addListener((change) => {
  const pending = pendingDownload;
  if (!pending || pending.id !== change.id) return;
  if (change.state?.current === "complete") {
    pending.routed
      ? pending.resolve(pending.filename)
      : pending.reject(new Error("下载已完成，但 Chrome 未将文件保存到指定子文件夹。"));
  } else if (change.state?.current === "interrupted") {
    pending.reject(new Error("Chrome 下载中断。"));
  }
});

async function downloadOne(row, folder, name = row.name) {
  if (stopRequested) throw new Error("已终止。");
  const tabId = await ensureExportTab();
  await navigateExportTab(tabId, row.pageUrl || EXPORT_LOG_URL);
  let resolveDownload;
  let rejectDownload;
  const completion = new Promise((resolve, reject) => {
    resolveDownload = resolve;
    rejectDownload = reject;
  });
  const pending = {
    name, folder, id: null, routed: false,
    resolve: resolveDownload, reject: rejectDownload,
  };
  pendingDownload = pending;
  const timeout = setTimeout(() => rejectDownload(new Error(`${row.name} 没有触发 Chrome 下载。`)), 120000);
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "downloadExport", name: row.name });
    if (response?.error || !response?.clicked) throw new Error(response?.error || "没有点击到下载按钮。");
    return await completion;
  } finally {
    clearTimeout(timeout);
    if (pendingDownload === pending) pendingDownload = null;
  }
}

function expectedExports(tasks, records, batch) {
  const counts = new Map();
  for (const task of tasks) {
    const record = records[task.id];
    if (record?.status === "submitted" && record.updatedAt >= batch.startedAt) {
      counts.set(task.month, (counts.get(task.month) || 0) + 1);
    }
  }
  return counts;
}

function batchStartedMinute(batch) {
  const date = new Date(batch.startedAt);
  if (Number.isNaN(date.getTime())) throw new Error("导出任务开始时间无效。");
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function newBatchRow(row, batch, baseline) {
  if (baseline.has(row.name) || !row.createdAt) return false;
  const startedMinute = batchStartedMinute(batch);
  return batch.baselineComplete ? row.createdAt >= startedMinute : row.createdAt > startedMinute;
}

function matchTasksToExports(tasks, records, batch, rows) {
  const baseline = new Set(batch.baseline);
  const byMonth = new Map();
  for (const task of tasks) {
    const record = records[task.id];
    if (record?.status !== "submitted" || record.updatedAt < batch.startedAt) continue;
    if (!byMonth.has(task.month)) byMonth.set(task.month, []);
    byMonth.get(task.month).push({ task, submittedAt: record.updatedAt });
  }
  const matched = new Map();
  for (const [month, submissions] of byMonth) {
    const candidates = rows.filter((row) => newBatchRow(row, batch, baseline) && exportMonth(row.name) === month);
    // Extra records from a manual or concurrent export make the keyword association ambiguous.
    if (candidates.length !== submissions.length) continue;
    submissions.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    candidates.sort((a, b) => a.createdAt.localeCompare(b.createdAt) ||
      Number(a.name.match(/-(\d+)$/)?.[1] || 0) - Number(b.name.match(/-(\d+)$/)?.[1] || 0));
    candidates.forEach((row, index) => matched.set(row.name, submissions[index].task));
  }
  return matched;
}

function exportMonth(name) {
  if (name.includes("Last-30-days")) return RECENT;
  const match = name.match(/Competitor-US-(\d{4})\.(\d{2})-/i);
  return match ? `${match[1]}-${match[2]}` : null;
}

async function runDownloads(tasks, batch) {
  downloadRunning = true;
  try {
    const records = await chrome.storage.local.get(tasks.map((task) => task.id));
    const counts = expectedExports(tasks, records, batch);
    const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
    if (!total) {
      setStatus("本次没有新提交的导出文件。已有的历史文件请到「我的导出」下载。");
      return;
    }
    const baseline = new Set(batch.baseline);
    const deadline = Date.now() + 20 * 60 * 1000;
    while (!stopRequested && Date.now() < deadline) {
      let rows;
      try {
        rows = await scanExportRows({ since: batch.startedAt });
      } catch (error) {
        if (stopRequested) throw error;
        setStatus(`导出列表暂时无法读取，15 秒后重试。已提交的查询不会重复导出。${error.message}`);
        for (let second = 0; second < 15 && !stopRequested; second++) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        continue;
      }
      if (!batch.baselineComplete) {
        const minute = batchStartedMinute(batch);
        if (rows.some((row) => !baseline.has(row.name) && row.createdAt === minute && counts.has(exportMonth(row.name)))) {
          throw new Error("开始时未能完整读取旧记录；同一分钟的文件无法安全区分。请用「选择此前的导出文件」核对后手动勾选下载。");
        }
      }
      const selected = [];
      let found = 0;
      for (const [month, count] of counts) {
        const candidates = rows
          .filter((row) => newBatchRow(row, batch, baseline) && exportMonth(row.name) === month)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        found += Math.min(candidates.length, count);
        if (candidates.length < count) continue;
        selected.push(...candidates.slice(0, count));
      }
      const matched = matchTasksToExports(tasks, records, batch, rows);
      for (const row of selected) {
        if (stopRequested) break;
        if (!row.complete || batch.downloaded[row.name]) continue;
        const task = matched.get(row.name);
        const name = task ? taskFileBase(row, task) : row.name;
        setStatus(`正在下载 ${name} 到 Chrome 下载目录/${batch.folder}……`);
        const filename = await downloadOne(row, batch.folder, name);
        batch.downloaded[row.name] = filename;
        batch.named ||= {};
        batch.named[row.name] = Boolean(task);
        await chrome.storage.local.set({ downloadBatch: batch });
      }
      const done = selected.filter((row) => batch.downloaded[row.name]).length;
      if (selected.length >= total && done >= total) {
        const named = selected.filter((row) => batch.named?.[row.name]).length;
        setStatus(`全部完成：已下载 ${done} 个文件到 Chrome 下载目录/${batch.folder}。${named < done ? `其中 ${done - named} 个因同月记录无法准确对应关键词，保留原文件名。` : "文件名已包含查询关键词。"}`);
        return;
      }
      setStatus(`等待后台生成文件：本次 ${total} 个导出，已找到 ${found} 个，已下载 ${done} 个。`);
      for (let second = 0; second < 15 && !stopRequested; second++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    if (!stopRequested) throw new Error("已等待 20 分钟，仍有文件未生成。稍后点击「继续下载已提交文件」。");
  } finally {
    downloadRunning = false;
  }
}

function stopDownloadFlow() {
  if (!downloadRunning) return false;
  if (exportTabId !== null) chrome.tabs.sendMessage(exportTabId, { type: "stopExportScan" }).catch(() => {});
  if (pendingDownload && pendingDownload.id !== null) chrome.downloads.cancel(pendingDownload.id).catch(() => {});
  return true;
}

resumeDownloadsButton.addEventListener("click", async () => {
  if (running) return;
  let tasks;
  try { tasks = buildTasks(); }
  catch (error) { setStatus(error.message); return; }
  const { downloadBatch: batch } = await chrome.storage.local.get("downloadBatch");
  if (!batch || batch.key !== batchKey(tasks)) {
    setStatus("这组任务还没有自动下载记录。此前提交的文件可点「选择此前的导出文件」。");
    return;
  }
  try {
    batch.folder = downloadFolder(folderField.value);
    await chrome.storage.local.set({ downloadBatch: batch });
    stopRequested = false;
    toggleControls(true);
    downloadRunning = true;
    await runDownloads(tasks, batch);
  } catch (error) {
    setStatus(stopRequested ? "已终止下载。" : error.message);
  } finally {
    downloadRunning = false;
    toggleControls(false);
    await closeExportTab();
  }
});

document.getElementById("show-history").addEventListener("click", async () => {
  if (running) return;
  try {
    const tasks = buildTasks();
    const months = new Set(tasks.map((task) => task.month));
    stopRequested = false;
    toggleControls(true);
    downloadRunning = true;
    setStatus("正在读取「我的导出」记录……");
    const rows = (await scanExportRows()).filter((row) => row.complete && months.has(exportMonth(row.name)));
    const list = document.getElementById("historical-list");
    list.replaceChildren();
    for (const row of rows) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.exportName = row.name;
      const text = document.createElement("span");
      text.textContent = `${row.createdAt} · ${row.name}`;
      label.append(checkbox, text);
      list.append(label);
    }
    document.getElementById("historical-downloads").hidden = false;
    setStatus(rows.length ? `找到 ${rows.length} 条对应月份的已完成导出。请勾选本次需要的文件。` : "对应月份没有已完成的导出文件。");
  } catch (error) {
    setStatus(stopRequested ? "已终止。" : error.message);
  } finally {
    downloadRunning = false;
    toggleControls(false);
    await closeExportTab();
  }
});

document.getElementById("download-selected").addEventListener("click", async () => {
  if (running) return;
  const names = [...document.querySelectorAll("#historical-list input:checked")].map((input) => input.exportName);
  if (!names.length) { setStatus("请先勾选要下载的文件。"); return; }
  try {
    const folder = downloadFolder(folderField.value);
    stopRequested = false;
    toggleControls(true);
    downloadRunning = true;
    const rows = await scanExportRows({ wantedNames: new Set(names) });
    const byName = new Map(rows.map((row) => [row.name, row]));
    let done = 0;
    for (const name of names) {
      if (stopRequested) break;
      const row = byName.get(name);
      if (!row?.complete) throw new Error(`${name} 当前找不到或尚未完成。`);
      setStatus(`正在下载 ${name}（${done + 1}/${names.length}）……`);
      await downloadOne(row, folder);
      done++;
    }
    setStatus(stopRequested ? `已终止，已下载 ${done}/${names.length} 个文件。` : `已下载 ${done} 个文件到 Chrome 下载目录/${folder}。`);
  } catch (error) {
    setStatus(stopRequested ? "已终止下载。" : error.message);
  } finally {
    downloadRunning = false;
    toggleControls(false);
    await closeExportTab();
  }
});
