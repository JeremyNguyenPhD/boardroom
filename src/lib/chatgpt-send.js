(function publishChatGPTSend(root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.BoardroomChatGPTSend = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function createExports() {
  // Runs INSIDE the ChatGPT page (via webview.executeJavaScript), so it may only
  // use browser globals. It resolves to a log record describing what happened.
  //
  // Why each step exists (Super Send sometimes missed ChatGPT, November 2026):
  //  - The message box is looked for repeatedly for a few seconds, because right
  //    after New Chat (or any reload) the page may not have drawn it yet.
  //  - Only a VISIBLE box is used. ChatGPT's box lost its "prompt-textarea" id in
  //    November 2026, so the old code fell through to generic selectors such as
  //    "textarea", which can match a hidden helper box instead of the real one.
  //  - If the Send button has not become clickable after a few seconds, the text is
  //    typed in again using the browser's own "insert text" command, which ChatGPT's
  //    editor always notices.
  //  - The record notes whether ChatGPT was still answering (a Stop button showing),
  //    since ChatGPT will not take a new message until it has finished.
  async function chatgptSendInPage(prompt, options) {
    const opts = Object.assign({
      findTimeoutMs: 5000,
      findIntervalMs: 250,
      firstPollDelayMs: 300,
      pollIntervalMs: 500,
      retypeAfterMs: 3000,
      sendTimeoutMs: 12000
    }, options || {});

    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const now = () => Date.now();
    const norm = (text) => String(text || '').replace(/\s+/g, '');
    const started = now();

    const log = {
      at: new Date(started).toISOString(),
      url: String(location.href),
      promptChars: prompt.length,
      composer: null,
      selector: null,
      findTries: 0,
      writeMethods: [],
      textRegistered: null,
      polls: 0,
      busy: false,
      result: null
    };

    const COMPOSER_SELECTORS = [
      '#prompt-textarea',
      'div.ProseMirror[contenteditable="true"]',
      'form [contenteditable="true"]',
      'textarea[data-id="root"]',
      'textarea[placeholder*="Message" i]',
      'form textarea',
      '[contenteditable="true"]',
      'textarea'
    ];
    const SEND_SELECTORS = [
      'button[data-testid="send-button"]',
      'button[data-testid="fruitjuice-send-button"]',
      'button[aria-label*="Send"]',
      'button[aria-label*="send" i]',
      'button[data-testid*="send"]'
    ];
    const STOP_SELECTORS = [
      'button[data-testid="stop-button"]',
      'button[aria-label*="Stop" i]'
    ];

    function isVisible(el) {
      if (!el || el.isConnected === false) return false;
      if (typeof el.getBoundingClientRect === 'function') {
        const box = el.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) return false;
      }
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return true;
    }

    function queryAll(selector) {
      try {
        return Array.from(document.querySelectorAll(selector));
      } catch (error) {
        return [];
      }
    }

    function findComposer() {
      for (const selector of COMPOSER_SELECTORS) {
        for (const el of queryAll(selector)) {
          if (isVisible(el)) return { el, selector };
        }
      }
      return null;
    }

    function readText(el) {
      return el.tagName === 'TEXTAREA' ? el.value : el.textContent;
    }

    function escapeHtml(text) {
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // The original method: set the text directly, then tell the page it changed.
    function writeDirect(el) {
      if (el.tagName === 'TEXTAREA') {
        // ChatGPT is a React page: setting .value directly shows the text but
        // React's state stays empty, so Send stays disabled. Use the native setter.
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        nativeSetter.call(el, prompt);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        // One paragraph per line; the text is escaped so "<" and "&" stay as typed.
        el.innerHTML = prompt.split('\n')
          .map((line) => (line ? '<p>' + escapeHtml(line) + '</p>' : '<p><br></p>'))
          .join('');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      log.writeMethods.push('direct');
    }

    // The backup method: select everything in the box and type over it with the
    // browser's own insert-text command, as if pasted by the person.
    function writeAsTyping(el) {
      el.focus();
      document.execCommand('selectAll', false, null);
      const ok = document.execCommand('insertText', false, prompt);
      log.writeMethods.push(ok ? 'insertText' : 'insertText-refused');
    }

    function findReadySendButton() {
      for (const selector of SEND_SELECTORS) {
        for (const btn of queryAll(selector)) {
          if (!btn.disabled && isVisible(btn)) return btn;
        }
      }
      return null;
    }

    function isBusy() {
      return STOP_SELECTORS.some((selector) => queryAll(selector).some(isVisible));
    }

    // 1. Find the message box, waiting for it if the page is still drawing.
    let found = null;
    while (true) {
      log.findTries += 1;
      found = findComposer();
      if (found || now() - started >= opts.findTimeoutMs) break;
      await wait(opts.findIntervalMs);
    }
    if (!found) {
      log.busy = isBusy();
      log.result = 'input not found; prompt not sent';
      return log;
    }
    const input = found.el;
    log.composer = input.tagName + '#' + (input.id || '');
    log.selector = found.selector;

    // 2. Put the prompt in and check the box now shows it.
    writeDirect(input);
    log.textRegistered = norm(readText(input)) === norm(prompt);
    if (!log.textRegistered) {
      writeAsTyping(input);
      log.textRegistered = norm(readText(input)) === norm(prompt);
    }

    // 3. Wait for Send to become clickable, retyping once if it is slow.
    await wait(opts.firstPollDelayMs);
    const pollStarted = now();
    let retyped = log.writeMethods.includes('insertText');
    while (true) {
      log.polls += 1;
      const btn = findReadySendButton();
      if (btn) {
        btn.click();
        log.result = 'clicked ' + (btn.getAttribute('data-testid') || btn.getAttribute('aria-label'));
        log.ms = now() - started;
        return log;
      }
      if (isBusy()) log.busy = true;
      const elapsed = now() - pollStarted;
      if (!retyped && elapsed >= opts.retypeAfterMs) {
        writeAsTyping(input);
        log.textRegistered = norm(readText(input)) === norm(prompt);
        retyped = true;
      }
      if (elapsed >= opts.sendTimeoutMs) break;
      await wait(opts.pollIntervalMs);
    }

    // 4. Last resort: press Enter in the box, which ChatGPT treats as Send.
    const anyBtn = queryAll(SEND_SELECTORS[0])[0] || queryAll('button[aria-label*="Send" i]')[0];
    log.buttonSeen = anyBtn
      ? { testid: anyBtn.getAttribute('data-testid'), label: anyBtn.getAttribute('aria-label'), disabled: anyBtn.disabled }
      : null;
    input.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
    log.result = log.busy
      ? 'send button never enabled while ChatGPT was still answering; pressed Enter'
      : 'send button never enabled; pressed Enter';
    log.ms = now() - started;
    return log;
  }

  // The exact code string handed to webview.executeJavaScript.
  function buildChatGPTSendScript(prompt, options) {
    return '(' + chatgptSendInPage.toString() + ')(' +
      JSON.stringify(String(prompt)) + ', ' + JSON.stringify(options || {}) + ')';
  }

  return {
    buildChatGPTSendScript,
    chatgptSendInPage
  };
}));
