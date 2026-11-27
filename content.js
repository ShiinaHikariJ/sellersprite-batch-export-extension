if (!globalThis.__sellerSpriteBatchExportLoaded) {
  globalThis.__sellerSpriteBatchExportLoaded = true;

  const RECENT = "最近30天";
  const taskText = (task) => `${task.month} · ${task.keyword || "仅品牌"}${task.brand ? ` · 品牌 ${task.brand}` : ""}${task.includeVariants ? " · 含变体" : ""}`;
  let busy = false;
  let activeTask = null;
  let activeStage = "";
  let lastResult = null;
  let stopRequested = false;

  function checkStopped() {
    if (stopRequested) throw new Error("已终止当前任务。");
  }

  const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  function isVisible(element) {
    if (!element) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }

  async function waitFor(check, timeout, message) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      checkStopped();
      const result = check();
      if (result) return result;
      await sleep(150);
    }
    checkStopped();
    throw new Error(message);
  }

  function exactButton(label) {
    return [...document.querySelectorAll("button, a")].find(
      (element) => isVisible(element) && element.textContent.trim() === label,
    );
  }

  function monthField() {
    return document.querySelector(".date-select input.el-input__inner");
  }

  function keywordField() {
    return [...document.querySelectorAll("input")].find(
      (element) => isVisible(element) && (element.placeholder || "").includes("关键词"),
    );
  }

  function brandField() {
    return [...document.querySelectorAll("input")].find(
      (element) => isVisible(element) && (element.placeholder || "").includes("品牌"),
    );
  }

  function hasLoginPrompt() {
    return location.pathname.includes("/user/login") ||
      [...document.querySelectorAll("button")].some(
        (element) => isVisible(element) && element.textContent.trim() === "未登录",
      );
  }

  async function requireLookup() {
    if (!location.pathname.includes("/v3/competitor-lookup")) {
      throw new Error("请先在此标签页打开卖家精灵「查竞品」页面。");
    }
    await waitFor(
      () => monthField()?.value === RECENT || /^\d{4}-\d{2}$/.test(monthField()?.value || ""),
      30000,
      "查竞品页面的月份控件未加载完成。",
    );
    await waitFor(() => !hasLoginPrompt(), 12000, "此标签页尚未登录卖家精灵，请先登录。");
  }

  async function chooseMonth(target) {
    const input = monthField();
    const current = input.value;
    if (current === target) return;
    input.click();
    const dropdown = await waitFor(
      () => [...document.querySelectorAll(".el-select-dropdown")].find(isVisible),
      10000,
      "月份下拉菜单没有打开。",
    );
    const scroller = dropdown.querySelector(".el-select-dropdown__wrap");
    if (!scroller) throw new Error("找不到月份列表的滚动区域。");
    const direction = target === RECENT || (current !== RECENT && target > current) ? -1 : 1;

    for (let attempt = 0; attempt < 100; attempt++) {
      checkStopped();
      const option = [...dropdown.querySelectorAll(".el-select-dropdown__item")].find(
        (element) => element.textContent.trim() === target,
      );
      if (option) {
        option.scrollIntoView({ block: "nearest" });
        option.click();
        await waitFor(() => monthField()?.value === target, 30000, `月份未切换到 ${target}。`);
        return;
      }
      const before = scroller.scrollTop;
      scroller.scrollTop += direction * Math.max(scroller.clientHeight - 30, 80);
      if (scroller.scrollTop === before) break;
      await sleep(120);
    }
    throw new Error(`月份列表滚动到底仍找不到 ${target}。`);
  }

  function setInput(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function taskKeywords(task) {
    return Array.isArray(task.keywords) ? task.keywords : task.keyword ? [task.keyword] : [];
  }

  function keywordTags(dialog) {
    return [...dialog.querySelectorAll(".batch-input .el-tag")]
      .map((tag) => tag.textContent.trim());
  }

  async function setKeywords(task) {
    const keywords = taskKeywords(task);
    const input = keywordField();
    if (!input) throw new Error("找不到关键词输入框。");
    const trigger = input.closest?.(".el-input")?.querySelector(".icon-shangchuan");
    if (!trigger) {
      if (keywords.length > 1) throw new Error("找不到网页关键词框右侧的多关键词入口，未开始查询。");
      setInput(input, keywords[0] || "");
      return;
    }

    trigger.click();
    const dialog = await waitFor(
      () => [...document.querySelectorAll(".el-dialog")].find(
        (element) => isVisible(element) && element.querySelector(".batch-input .input-wrap"),
      ), 10000, "多关键词弹窗没有打开。",
    );
    const button = (label) => [...dialog.querySelectorAll("button")].find(
      (element) => element.textContent.trim() === label,
    );
    const clear = button("清除");
    if (!clear) throw new Error("多关键词弹窗里找不到「清除」按钮。");
    clear.click();
    await waitFor(() => keywordTags(dialog).length === 0, 5000, "多关键词弹窗未清空旧关键词。");

    for (const keyword of keywords) {
      checkStopped();
      const field = dialog.querySelector(".batch-input input");
      if (!field) throw new Error("多关键词弹窗里找不到输入框。");
      field.focus();
      setInput(field, keyword);
      if (!keywordTags(dialog).includes(keyword)) {
        await sleep(200);
        checkStopped();
      }
      if (!keywordTags(dialog).includes(keyword)) {
        for (const type of ["keydown", "keyup"]) {
          field.dispatchEvent(new KeyboardEvent(type, {
            key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true,
          }));
        }
      }
      await waitFor(() => keywordTags(dialog).includes(keyword), 5000, `未能添加关键词「${keyword}」。`);
    }
    if (keywordTags(dialog).length !== keywords.length) {
      throw new Error("多关键词弹窗中的数量与任务不一致，未开始查询。");
    }
    const confirm = button("确定");
    if (!confirm) throw new Error("多关键词弹窗里找不到「确定」按钮。");
    confirm.click();
    await waitFor(() => !isVisible(dialog), 10000, "多关键词弹窗未关闭，未开始查询。");
  }

  function urlKeywordsMatch(value, keywords) {
    if (!keywords.length) return !value;
    let actual;
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) actual = parsed;
    } catch { /* The site normally uses a delimited string. */ }
    actual ||= value.split(/[\n\r\t|,，;；]+/);
    actual = actual.map((keyword) => String(keyword).trim().toLowerCase()).filter(Boolean);
    const expected = keywords.map((keyword) => keyword.trim().toLowerCase());
    return actual.length === expected.length && expected.every((keyword) => actual.includes(keyword));
  }

  function findCheckbox(text) {
    const labels = [...document.querySelectorAll("label, span, div")].filter(
      (element) => element.textContent.trim() === text,
    );
    labels.sort((first, second) => first.querySelectorAll("*").length - second.querySelectorAll("*").length);
    for (const label of labels) {
      let container = label;
      for (let depth = 0; container && depth < 5; depth++, container = container.parentElement) {
        const native = container.querySelectorAll('input[type="checkbox"]');
        if (native.length === 1) return native[0];
        if (native.length > 1) break;
        const custom = container.querySelectorAll('[role="checkbox"]');
        if (custom.length === 1) return custom[0];
        if (custom.length > 1) break;
      }
    }
    return null;
  }

  async function setCheckbox(text, desired) {
    const checkbox = await waitFor(() => findCheckbox(text), 5000, `找不到「${text}」复选框。`);
    const checked = checkbox.matches('input[type="checkbox"]')
      ? checkbox.checked
      : checkbox.getAttribute("aria-checked") === "true";
    if (checked !== desired) checkbox.click();
    await waitFor(() => checkbox.matches('input[type="checkbox"]')
      ? checkbox.checked === desired
      : checkbox.getAttribute("aria-checked") === String(desired), 5000, `未能设置「${text}」。`);
    return checked !== desired;
  }

  function uncheck(text) {
    return setCheckbox(text, false);
  }

  function resultCount() {
    const labels = [...document.querySelectorAll("span, div, label")]
      .filter((element) => element.textContent.length < 100 && element.textContent.trim().startsWith("搜索结果数") && isVisible(element));
    labels.sort((first, second) => first.textContent.length - second.textContent.length);
    for (const label of labels) {
      let element = label;
      for (let depth = 0; element && depth < 4; depth++, element = element.parentElement) {
        const match = element.innerText.match(/搜索结果数\s*[:：]?\s*([\d,]+)/);
        if (match) return Number(match[1].replaceAll(",", ""));
      }
    }
    return null;
  }

  function loading() {
    const masks = [...document.querySelectorAll(".el-loading-mask")].filter(isVisible);
    if (!masks.length) return false;
    const table = document.querySelector(".el-table__body-wrapper, .el-table__body, .el-table");
    const exportButton = exactButton("导出");
    if (!table) return true;
    const overlaps = (first, second) => first && second &&
      first.left < second.right && first.right > second.left && first.top < second.bottom && first.bottom > second.top;
    const tableBox = table.getBoundingClientRect();
    const buttonBox = exportButton?.getBoundingClientRect();
    return masks.some((mask) => table.contains(mask) || mask.contains(table) ||
      overlaps(mask.getBoundingClientRect(), tableBox) || overlaps(mask.getBoundingClientRect(), buttonBox));
  }

  function resultSignature() {
    const table = document.querySelector(".el-table__body-wrapper, .el-table__body, .el-table");
    return table?.innerText || "";
  }

  function buttonUnobstructed(button) {
    const box = button.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(top && (button === top || button.contains(top)));
  }

  async function query(task, retry = 0) {
    const brand = task.brand || "";
    const includeVariants = Boolean(task.includeVariants);
    const keywords = taskKeywords(task);
    const initialWait = Date.now();
    const initialTimer = setInterval(() => {
      report(task, `等待查询结果：${task.month} · ${task.keyword}（${Math.max(1, Math.floor((Date.now() - initialWait) / 1000))} 秒）· 上一轮查询仍在加载`);
    }, 1000);
    try {
      await waitFor(() => !loading(), 300000, "上一轮查询仍在加载，未切换月份或关键词。");
    } finally {
      clearInterval(initialTimer);
    }
    await chooseMonth(task.month);
    const brandInput = brandField();
    if (brand && !brandInput) throw new Error("找不到品牌输入框。");
    const previousBrand = brandInput?.value || "";
    const variantsBox = findCheckbox("展示所有变体");
    const previousVariants = variantsBox ?
      (variantsBox.matches('input[type="checkbox"]') ? variantsBox.checked : variantsBox.getAttribute("aria-checked") === "true") : null;
    await setKeywords(task);
    if (brandInput) setInput(brandInput, brand);
    await setCheckbox("展示所有变体", includeVariants);
    const button = await waitFor(() => exactButton("立即查询"), 10000, "找不到「立即查询」按钮。");
    button.scrollIntoView({ block: "center" });
    const beforeClick = Date.now();
    const beforeClickTimer = setInterval(() => {
      report(task, `等待查询结果：${taskText(task)}（${Math.max(1, Math.floor((Date.now() - beforeClick) / 1000))} 秒）· 上一次加载尚未结束`);
    }, 1000);
    try {
      await waitFor(() => !loading() && buttonUnobstructed(button), 300000,
        "上一次结果仍在加载，未开始新的查询。");
    } finally {
      clearInterval(beforeClickTimer);
    }
    const previousMonthParam = new URL(location.href).searchParams.get("monthName") || "";
    const previousKeyword = new URL(location.href).searchParams.get("keywords") || "";
    const previousCount = resultCount();
    const previousSignature = resultSignature();
    button.click();
    const started = Date.now();
    let waitStage = "等待网址更新";
    report(task, `已点击查询：${taskText(task)}，等待结果。`);
    const timer = setInterval(() => {
      const seconds = Math.max(1, Math.floor((Date.now() - started) / 1000));
      report(task, `等待查询结果：${taskText(task)}（${seconds} 秒）· ${waitStage}`);
    }, 1000);
    try {
      await waitFor(() => {
        const parameters = new URL(location.href).searchParams;
        const monthParam = parameters.get("monthName") || "";
        if (!urlKeywordsMatch(parameters.get("keywords") || "", keywords) || monthField()?.value !== task.month ||
          (brandInput && brandInput.value !== brand)) return false;
        if (task.month === RECENT) return monthParam === "bsr_sales_nearly";
        if (!monthParam || monthParam === "bsr_sales_nearly") return false;
        return monthParam !== previousMonthParam || monthParam.replace(/\D/g, "").includes(task.month.replace("-", ""));
      }, 30000, `查询后网址未更新到 ${taskText(task)}。`);
      // 结果数可能先于表格更新，不能仅因数字稳定就点击导出。
      let stableSince = 0;
      let lastSnapshot = "";
      let sawLoading = false;
      let count = null;
      let signature = "";
      const queryChanged = !urlKeywordsMatch(previousKeyword, keywords) || previousBrand !== brand || previousVariants !== includeVariants ||
        (task.month === RECENT ? previousMonthParam !== "bsr_sales_nearly" : previousMonthParam === "bsr_sales_nearly" ||
          !previousMonthParam.replace(/\D/g, "").includes(task.month.replace("-", "")));
      while (Date.now() - started < 300000) {
        checkStopped();
        const masked = loading();
        if (masked) sawLoading = true;
        count = resultCount();
        signature = resultSignature();
        const updated = count !== previousCount || signature !== previousSignature;
        const correlated = !queryChanged || updated || sawLoading;
        const hasResults = count === 0 || signature.trim().length > 0;
        const ready = !masked && count !== null && hasResults && correlated;
        waitStage = masked ? "结果表仍在加载" : !correlated ? "等待本次结果更新" : "核对结果表稳定";
        const snapshot = `${count}|${signature}`;
        if (!ready) stableSince = 0;
        else if (!stableSince || snapshot !== lastSnapshot) stableSince = Date.now();
        lastSnapshot = snapshot;
        if (ready && Date.now() - started >= 5000 && Date.now() - stableSince >= 3000) {
          break;
        }
        await sleep(500);
      }
      if (count === null || Date.now() - started >= 300000) {
        throw new Error(`查询结果未能确认完成（已等 ${Math.floor((Date.now() - started) / 1000)} 秒；结果数 ${count ?? "未出现"}；结果表${loading() ? "仍在加载" : "未能确认更新"}），未点击导出。`);
      }
      checkStopped();
      const variantsChanged = await setCheckbox("展示所有变体", includeVariants);
      if (variantsChanged) {
        if (retry) throw new Error("页面查询后反复改变「展示所有变体」状态，未点击导出。");
        report(task, "已恢复「展示所有变体」设置，正在重新查询并等待结果。");
        clearInterval(timer);
        return await query(task, retry + 1);
      }
      if (loading()) throw new Error("结果表又开始加载，未点击导出。请稍后重试。");
      return count;
    } finally {
      clearInterval(timer);
    }
  }

  async function prepareExport() {
    const button = await waitFor(() => exactButton("导出"), 10000, "找不到普通「导出」按钮。");
    button.scrollIntoView({ block: "center" });
    const triggers = [...button.querySelectorAll("*"), button];
    let ancestor = button.parentElement;
    for (let depth = 0; ancestor && depth < 4; depth++, ancestor = ancestor.parentElement) triggers.push(ancestor);
    for (const element of triggers) {
      element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, view: window }));
      element.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false, view: window }));
      if (typeof PointerEvent !== "undefined") {
        element.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, view: window }));
        element.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false, view: window }));
      }
    }
    button.focus();
    if (!findCheckbox("导出主图")) {
      await sleep(800);
      if (!findCheckbox("导出主图")) {
        await chrome.runtime.sendMessage({ type: "revealExportOptions" }).catch(() => {});
      }
    }
    await uncheck("导出主图");
    await waitFor(() => !loading() && buttonUnobstructed(button), 30000,
      "结果表仍在加载或遮挡导出按钮，未点击导出。");
    return button;
  }

  async function saveResult(task, status, detail = "") {
    await chrome.storage.local.set({
      [task.id]: { status, detail, updatedAt: new Date().toISOString() },
    });
  }

  function report(task, text) {
    activeStage = text;
    chrome.runtime.sendMessage({ type: "taskProgress", taskId: task.id, text }).catch(() => {});
  }

  async function runTask(task, precheck) {
    let exportClicked = false;
    try {
      await requireLookup();
      report(task, `正在选择月份、关键词和品牌：${taskText(task)}`);
      const count = await query(task);
      report(task, `查询完成：${taskText(task)}，共 ${count} 条。`);
      if (count === 0) {
        if (!precheck) await saveResult(task, "no_results");
        return { status: "no_results", count };
      }
      const exportButton = await prepareExport();
      if (precheck) return { status: "precheck", count };

      checkStopped();
      if (loading() || !buttonUnobstructed(exportButton)) {
        throw new Error("结果表尚未完全加载或导出按钮被遮挡，未点击导出。");
      }
      await saveResult(task, "uncertain", "即将点击导出，若中断请先核对「我的导出」");
      checkStopped();
      exportClicked = true;
      report(task, `正在提交后台导出：${taskText(task)}`);
      exportButton.click();
      await waitFor(
        () => document.body.innerText.includes("数据导出中") && exactButton("等会儿看"),
        30000,
        "点击导出后没有出现后台提交提示，请先到「我的导出」核对。",
      );
      await saveResult(task, "submitted", `${count} 条查询结果`);
      exactButton("等会儿看")?.click();
      return { status: "submitted", count };
    } catch (error) {
      const status = exportClicked ? "uncertain" : stopRequested ? "stopped" : hasLoginPrompt() ? "login_required" : "failed";
      if (!precheck) await saveResult(task, status, error.message);
      return { status, message: error.message };
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === "ping") {
      respond({ ready: true, busy, task: activeTask, stage: activeStage, lastResult });
      return;
    }
    if (message?.type === "stopTask") {
      stopRequested = true;
      respond({ stopped: true, task: activeTask });
      return;
    }
    if (message?.type !== "runTask") return;
    if (busy) {
      respond({ status: "busy", task: activeTask, stage: activeStage });
      return;
    }
    busy = true;
    stopRequested = false;
    activeTask = message.task;
    activeStage = `正在处理 ${taskText(activeTask)}`;
    runTask(message.task, message.precheck)
      .then((result) => {
        lastResult = { ...result, taskId: message.task.id, precheck: Boolean(message.precheck) };
        respond(result);
      })
      .catch((error) => {
        lastResult = { status: "failed", taskId: message.task.id, message: error.message };
        respond(lastResult);
      })
      .finally(() => {
        busy = false;
        activeTask = null;
        activeStage = "";
      });
    return true;
  });
}
