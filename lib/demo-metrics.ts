const receiver = "https://portfolio-niraj-mohabeys-projects.vercel.app";
const actions = {
  "/": ["overview", "requests", "approvals", "budgets", "orders", "activity", "lab", "open_guide", "new_request"],
  "/recovery": ["architecture", "ci_results", "recorded_run", "release"],
};

export function startDemoMetrics(browser: typeof window, path: string, internalNavigation: boolean) {
  const { location, document, navigator } = browser;
  if (location.origin !== "https://procuredesk-xi.vercel.app" || (path !== "/" && path !== "/recovery")) return;
  const allowed = actions[path];
  let clientId: string | null;
  try {
    const excluded = "portfolio.analytics.excluded";
    if (location.hash === "#analytics-excluded") {
      browser.sessionStorage.setItem(excluded, "1");
      return;
    }
    if (navigator.doNotTrack === "1" || ("globalPrivacyControl" in navigator && navigator.globalPrivacyControl === true) ||
        browser.sessionStorage.getItem(excluded) === "1" || browser.localStorage.getItem(excluded) === "1") return;
    clientId = browser.localStorage.getItem("portfolio.demo.client");
    if (!clientId || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(clientId)) {
      clientId = browser.crypto.randomUUID();
      browser.localStorage.setItem("portfolio.demo.client", clientId);
    }
  } catch { return; }

  // A hidden zero-height frame can trigger GA's scroll event on page load.
  const frame = document.createElement("iframe");
  frame.width = frame.height = "1";
  frame.style.cssText = "position:fixed;top:0;left:0;border:0;visibility:hidden;pointer-events:none";
  frame.tabIndex = -1;
  frame.ariaHidden = "true";
  frame.title = "Anonymous demo statistics";
  frame.referrerPolicy = "no-referrer";
  frame.src = receiver + "/demo-metrics.html";
  const pending: string[] = [];
  let ready = false;
  function sendAction(action: string) {
    frame.contentWindow?.postMessage({ channel: "portfolio-demo-v1", type: "action", action }, receiver);
  }
  frame.addEventListener("load", () => {
    frame.contentWindow?.postMessage({
      channel: "portfolio-demo-v1", type: "open", clientId, path,
      fromPortfolio: !internalNavigation && document.referrer.startsWith(receiver + "/"),
      internal: internalNavigation || document.referrer.startsWith(location.origin + "/"),
    }, receiver);
    ready = true;
    pending.splice(0).forEach(sendAction);
  }, { once: true });
  function record(event: MouseEvent) {
    if (!(event.target instanceof browser.Element)) return;
    const action = event.target.closest("[data-demo-action]")?.getAttribute("data-demo-action");
    if (!action || !allowed.includes(action)) return;
    if (ready) sendAction(action);
    else if (pending.length < 20) pending.push(action);
  }
  document.addEventListener("click", record, true);
  document.body.appendChild(frame);
  return () => {
    document.removeEventListener("click", record, true);
    frame.remove();
  };
}
