if (!globalThis.__sellerSpriteExportLogLoaded) {
  globalThis.__sellerSpriteExportLogLoaded = true;
  let stopRequested = false;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitFor(check, timeout, message) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (stopRequested) throw new Error("已终止下载扫描。");
      const result = check();
      if (result) return result;
      await sleep(150);
    }
    throw new Error(message);
  }

  const recordName = /Competitor-US-(?:\d{4}\.\d{2}|Last-30-days)-\d+/i;

  function recordElements() {
    const standard = [...document.querySelectorAll(".el-table__row, table tbody tr, [role='row']")];
    if (standard.some((element) => /20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(element.innerText || ""))) return standard;

    const found = new Map();
    for (const element of document.querySelectorAll("*")) {
      const name = (element.innerText || "").trim();
      if (!recordName.test(name) || name !== name.match(recordName)?.[0] || found.has(name)) continue;
      let parent = element.parentElement;
      for (let level = 0; parent && level < 8; level++, parent = parent.parentElement) {
        const text = parent.innerText || "";
        const names = [...text.matchAll(/Competitor-US-(?:\d{4}\.\d{2}|Last-30-days)-\d+/gi)];
        if (new Set(names.map((match) => match[0])).size > 1) break;
        if (text.includes("查竞品") && /20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(text)) {
          found.set(name, parent);
          break;
        }
      }
    }
    return [...found.values()];
  }

  function rows() {
    return recordElements()
      .map((element) => {
        const text = element.innerText || "";
        const name = text.match(recordName)?.[0];
        if (!name || !text.includes("查竞品")) return null;
        return {
          name,
          createdAt: text.match(/20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/)?.[0] || "",
          complete: text.includes("已完成"),
        };
      })
      .filter(Boolean);
  }

  function pageReady() {
    const text = document.body.innerText || "";
    return recordElements().length > 0 || recordName.test(text) ||
      /暂无数据|暂无记录|暂无导出记录|没有数据|没有记录|无数据|0\s*-\s*0\s*\/\s*0/.test(text);
  }

  function pageDates() {
    return recordElements()
      .map((element) => (element.innerText || "").match(/20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/)?.[0])
      .filter(Boolean);
  }

  function nextPageUrl() {
    const link = document.querySelector('.pagination a[aria-label="Next"]');
    if (!link || link.closest(".disabled, .is-disabled")) return null;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname !== "/v2/export-log" || url.href === location.href) return null;
    return url.href;
  }

  async function readPage(message = {}) {
    if (location.pathname !== "/v2/export-log") throw new Error("没有打开「我的导出」页面。");
    stopRequested = false;
    await waitFor(pageReady, message.timeoutMs || 30000, "导出列表没有加载。");
    const dates = pageDates();
    const elements = recordElements();
    return {
      items: rows(), nextUrl: nextPageUrl(), pageUrl: location.href,
      rawCount: elements.length || (/暂无数据|暂无记录|暂无导出记录|没有数据|没有记录|无数据/.test(document.body.innerText || "") ? 0 : nextPageUrl() ? 1 : 0),
      oldestCreatedAt: dates.length ? dates.sort()[0] : null,
    };
  }

  async function download(name) {
    stopRequested = false;
    await waitFor(pageReady, 30000, "导出列表没有加载。");
    const row = recordElements()
      .find((element) => (element.innerText || "").includes(name));
    if (!row) throw new Error(`当前页找不到导出记录 ${name}。`);
    if (!(row.innerText || "").includes("已完成")) throw new Error(`${name} 尚未生成完成。`);
    const link = row.querySelector('td:last-child a.download-excel[href], a.download-excel[href], a[download][href]');
    if (!link) throw new Error(`找不到 ${name} 的下载链接。`);
    link.click();
    return { clicked: true };
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === "stopExportScan") {
      stopRequested = true;
      respond({ stopped: true });
      return;
    }
    if (message?.type === "readExportPage") {
      readPage(message).then(respond).catch((error) => respond({ error: error.message }));
      return true;
    }
    if (message?.type === "downloadExport") {
      download(message.name)
        .then(respond)
        .catch((error) => respond({ error: error.message }));
      return true;
    }
  });
}
