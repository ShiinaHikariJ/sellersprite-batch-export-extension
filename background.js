chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL("dashboard.html");
  const existing = (await chrome.tabs.query({})).find((tab) => tab.url === url);
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url });
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "revealExportOptions" || !sender.tab?.id) return;
  chrome.scripting.executeScript({
    target: { tabId: sender.tab.id },
    world: "MAIN",
    func: () => {
      const button = [...document.querySelectorAll("button, a")]
        .find((element) => element.textContent.trim() === "导出" && element.getClientRects().length);
      if (!button) return false;
      let element = button;
      for (let depth = 0; element && depth < 6; depth++, element = element.parentElement) {
        const component = element.__vue__;
        if (typeof component?.handleMouseEnter === "function") component.handleMouseEnter();
      }
      return true;
    },
  }).then((results) => respond({ revealed: Boolean(results[0]?.result) }))
    .catch((error) => respond({ error: error.message }));
  return true;
});
