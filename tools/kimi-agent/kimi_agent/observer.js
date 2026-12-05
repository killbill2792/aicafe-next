(({thread, binding}) => {
  const allowed = () => {
    const m=location.pathname.match(/^\/(?:g\/[^/]+\/)?c\/([0-9a-f-]{36})\/?$/i);
    return location.origin==='https://chatgpt.com' && m &&
      m[1].toLowerCase()===thread && thread!=='6b11ebdf-0954-83e8-9b0c-714d7b782bd3';
  };
  if (!allowed()) return;
  if (window.__kimiObserver?.thread===thread && window.__kimiObserver?.binding===binding) return;
  window.__kimiObserver?.observer.disconnect();
  let previous = "";
  const visible = e => !!e && e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility !== "hidden";
  function snapshot() {
    if (!allowed()) {
      observer.disconnect();
      delete window.__kimiObserver;
      return;
    }
    const stop = !!document.querySelector('[data-turn-state="in_progress"]') || [...document.querySelectorAll('button')].some(e =>
      visible(e) && (/^stop(?: generating| streaming)?$/i.test(e.getAttribute('aria-label') || e.textContent.trim())
        || e.dataset.testid === 'stop-button'));
    const turns = [...document.querySelectorAll('[data-message-author-role]')];
    const last = turns.at(-1);
    const alerts = [...document.querySelectorAll('[role=alert],[role=dialog],[role=alertdialog],[data-testid=error-message],[data-codex-approval-surface=true],main h1,main h2')]
      .filter(visible).map(e => e.innerText.slice(0, 300)).join(' ');
    const body = document.body?.innerText || '';
    const flags = [
      /log in to chatgpt|sign in to chatgpt/i.test(body) ||
        [...document.querySelectorAll('a[href*="/auth/login"],button[data-testid=login-button]')].some(visible),
      /different account|don.t have access|belongs to another account/i.test(body),
      /thread not found|conversation not found|failed to resume/i.test(body),
      /unusual activity|rate limit|usage limit|try again later/i.test(body)
    ];
    const signal = JSON.stringify([stop, last?.getAttribute('data-message-author-role') || '',
      last?.getAttribute('data-message-id') || turns.length, alerts, flags]);
    if (signal !== previous) {
      previous = signal;
      Promise.resolve(window[binding]()).catch(() => {});
    }
  }
  const observer = new MutationObserver(snapshot);
  observer.observe(document.documentElement, {subtree:true, childList:true,
    attributes:true, characterData:true, attributeFilter:['aria-label','data-testid','data-message-author-role','data-message-id','data-turn-state','data-state','role','class','hidden','style']});
  window.__kimiObserver = {thread, binding, observer};
  snapshot();
})
