function install(expected) {
  if (location.href !== expected || window.__kimiObserver || window.top !== window) return;
  if (!document.documentElement) {
    document.addEventListener('DOMContentLoaded', () => install(expected), {once:true});
    return;
  }
  const visible = el => !!el && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== "hidden";
  const any = selector => [...document.querySelectorAll(selector)].some(visible);
  const snapshot = () => {
    if (location.href !== expected) return null;
    const banners = [...document.querySelectorAll(
      '[role="alert"],[data-testid="error-message"],main h1,main h2'
    )].filter(visible).map(el => el.innerText || '').join('\n');
    const composer = document.querySelector('#prompt-textarea');
    return {
      wrong_account: /you (?:don['’]t|do not) have access/i.test(banners),
      missing: /conversation not found|thread not found|unable to load conversation/i.test(banners),
      login: any('a[href*="/auth/login"],button[data-testid="login-button"]') && !visible(composer),
      error: /something went wrong|network error|error generating|try again|failed to load/i.test(banners),
      busy: any('button[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Stop streaming"]'),
      ready: visible(composer),
    };
  };
  let last = '', scheduled = false;
  const report = () => {
    scheduled = false;
    const state = snapshot();
    if (!state) return;
    const encoded = JSON.stringify(state);
    if (encoded === last) return;
    last = encoded;
    Promise.resolve(window.__kimiReport(state)).catch(() => {});
  };
  const observer = new MutationObserver(() => {
    if (!scheduled) { scheduled = true; queueMicrotask(report); }
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, characterData: true
  });
  window.__kimiObserver = observer;
  report();
}
