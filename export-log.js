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

  function rows() {
    return [...document.querySelectorAll(".el-table__row, tbody tr")]
      .map((element) => {
        const text = element.innerText || "";
        const name = text.match(/Competitor-US-(?:\d{4}\.\d{2}|Last-30-days)-\d+/i)?.[0];
        if (!name || !text.includes("查竞品")) return null;
        return {
          name,
          createdAt: text.match(/20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}/)?.[0] || "",
          complete: text.includes("已完成"),
        };
      })
      .filter(Boolean);
  }

  function pageButton(direction) {
    return document.querySelector(`.el-pagination .btn-${direction}`);
  }

  async function turn(direction) {
    const button = pageButton(direction);
    if (!button || button.disabled || button.classList.contains("is-disabled")) return false;
    const first = rows()[0]?.name;
    button.click();
    await waitFor(() => rows()[0]?.name !== first, 15000, "导出列表翻页超时。");
    return true;
  }

  async function firstPage() {
    for (let index = 0; index < 30 && await turn("prev"); index++);
  }

  async function scan() {
    if (!location.pathname.includes("/v2/export-log")) throw new Error("没有打开「我的导出」页面。");
    stopRequested = false;
    await waitFor(() => rows().length || document.body.innerText.includes("暂无数据"), 30000, "导出列表没有加载。");
    await firstPage();
    const all = new Map();
    for (let page = 0; page < 30; page++) {
      for (const row of rows()) all.set(row.name, { ...row, page });
      chrome.runtime.sendMessage({ type: "exportScanProgress", pages: page + 1, count: all.size }).catch(() => {});
      if (!await turn("next")) break;
    }
    return [...all.values()];
  }

  async function download(name, page) {
    stopRequested = false;
    await firstPage();
    for (let index = 0; index < page; index++) {
      if (!await turn("next")) throw new Error(`找不到导出列表第 ${page + 1} 页。`);
    }
    const row = [...document.querySelectorAll(".el-table__row, tbody tr")]
      .find((element) => (element.innerText || "").includes(name));
    if (!row) throw new Error(`找不到导出记录 ${name}。`);
    if (!(row.innerText || "").includes("已完成")) throw new Error(`${name} 尚未生成完成。`);
    const lastCell = [...row.querySelectorAll("td")].at(-1) || row;
    const button = lastCell.querySelector('[title*="下载"], [aria-label*="下载"], [class*="download"], [class*="Download"], a, button, i, span');
    if (!button) throw new Error(`找不到 ${name} 的下载按钮。`);
    button.click();
    return { clicked: true };
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === "stopExportScan") {
      stopRequested = true;
      respond({ stopped: true });
      return;
    }
    if (message?.type === "scanExports") {
      scan().then((items) => respond({ items })).catch((error) => respond({ error: error.message }));
      return true;
    }
    if (message?.type === "downloadExport") {
      download(message.name, message.page)
        .then(respond)
        .catch((error) => respond({ error: error.message }));
      return true;
    }
  });
}
