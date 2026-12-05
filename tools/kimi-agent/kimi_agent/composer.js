({thread, text, phase}) => {
  // Route and forbidden-thread guards execute in the SAME JS task as any DOM write.
  const route = location.pathname.match(/^\/(?:g\/[^/]+\/)?c\/([0-9a-f-]{36})\/?$/i);
  if (location.origin !== 'https://chatgpt.com' || !route ||
      route[1].toLowerCase() !== thread ||
      thread === '6b11ebdf-0954-83e8-9b0c-714d7b782bd3') return 'route_changed';
  const visible = e => !!e && e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility !== 'hidden';
  if ([...document.querySelectorAll('input[type=password], [data-testid=stop-button], [role=dialog], [role=alertdialog], [data-codex-approval-surface=true]')].some(visible))
    return 'blocked_surface';
  if ([...document.querySelectorAll('button')].some(e => visible(e) &&
      /^stop(?: generating| streaming)?$/i.test(e.getAttribute('aria-label') || e.textContent.trim())))
    return 'generating';
  const body = document.body?.innerText || '';
  if (/log in to chatgpt|sign in to chatgpt|different account|thread not found|conversation not found|failed to resume|unusual activity|rate limit|usage limit/i.test(body))
    return 'blocked_text';
  const candidates = [...document.querySelectorAll('#prompt-textarea[contenteditable=true], textarea#prompt-textarea')].filter(visible);
  if (candidates.length !== 1) return 'composer_unknown';
  const el = candidates[0];
  const current = () => ('value' in el ? el.value : el.innerText).trim();
  if (phase === 'fill') {
    if (current()) return 'human_draft';
    // Do not activate a tab/window or change DOM focus. Use the exact composer
    // element and dispatch its input event. An editor that does not acknowledge
    // this mutation fails closed at the subsequent observed send-control check.
    if ('value' in el) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, text);
    } else {
      el.textContent = text;
    }
    el.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:text}));
    return current() === text.trim() ? 'filled' : 'fill_unknown';
  }
  if (phase !== 'send' || current() !== text.trim()) return 'draft_changed';
  const buttons = [...document.querySelectorAll('button[data-testid=send-button]')].filter(visible);
  if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled') === 'true')
    return 'send_unavailable';
  buttons[0].click(); // semantic DOM element, not screen coordinates
  return 'clicked';
}
