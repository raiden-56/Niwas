// A small Chrome DevTools Protocol driver: it starts headless Chrome and drives the local app.
// Used to capture the sample data for the static demo. Set CHROME_PATH if Chrome is elsewhere.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : 'google-chrome');
const PORT = 9377;
const BASE = process.env.DEMO_SOURCE || 'http://localhost:3000';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function launch(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const profile = path.join(outDir, 'profile-' + Date.now());
  const chrome = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--window-size=1280,900', 'about:blank'],
    { stdio: 'ignore' },
  );
  let target;
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((item) => item.type === 'page');
    } catch {
      /* not up yet */
    }
  }
  if (!target) {
    chrome.kill();
    throw new Error('Chrome did not start');
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  let nextId = 0;
  const waiting = new Map();
  const listeners = new Set();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    } else if (message.method) {
      for (const listener of listeners) listener(message);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      nextId += 1;
      waiting.set(nextId, { resolve, reject });
      socket.send(JSON.stringify({ id: nextId, method, params }));
    });
  const once = (method, timeout = 15000) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        listeners.delete(listener);
        resolve(null);
      }, timeout);
      const listener = (message) => {
        if (message.method === method) {
          clearTimeout(timer);
          listeners.delete(listener);
          resolve(message.params);
        }
      };
      listeners.add(listener);
    });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error('page script failed: ' + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
    return result.result.value;
  };
  const waitFor = async (expression, timeout = 10000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await evaluate(`Boolean(${expression})`)) return true;
      await sleep(150);
    }
    return false;
  };
  const size = (width, height, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const go = async (url, ready = "document.querySelector('main h1')") => {
    const loaded = once('Page.loadEventFired');
    await send('Page.navigate', { url: url.startsWith('http') ? url : BASE + url });
    await loaded;
    const ok = await waitFor(ready, 12000);
    await sleep(500);
    return ok;
  };
  const key = async (name, modifiers = 0) => {
    const codes = { Tab: 9, Enter: 13, Escape: 27, ' ': 32, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35 };
    const base = { key: name, code: name === ' ' ? 'Space' : name, windowsVirtualKeyCode: codes[name], nativeVirtualKeyCode: codes[name], modifiers };
    const text = name === 'Enter' ? '\r' : name === ' ' ? ' ' : undefined;
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(120);
  };
  const type = async (text) => {
    await send('Input.insertText', { text });
    await sleep(100);
  };
  const shot = async (file, fullPage = false) => {
    let params = { format: 'png' };
    if (fullPage) {
      const metrics = await send('Page.getLayoutMetrics');
      const { width, height } = metrics.cssContentSize;
      params = { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(height, 6000), scale: 1 } };
    }
    const { data } = await send('Page.captureScreenshot', params);
    fs.writeFileSync(path.join(outDir, file), Buffer.from(data, 'base64'));
  };
  const pdf = async (file) => {
    const { data } = await send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, paperWidth: 8.27, paperHeight: 11.69, marginTop: 0.5, marginBottom: 0.5, marginLeft: 0.5, marginRight: 0.5 });
    const bytes = Buffer.from(data, 'base64');
    fs.writeFileSync(path.join(outDir, file), bytes);
    return (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  };
  /** Signs in through the app's own sign-in page with a seeded demo account and the on-screen development code. */
  const signIn = async (label) => {
    await send('Network.clearBrowserCookies');
    await go('/login', "document.querySelector('#demo-heading')");
    const picked = await evaluate(`(() => {
      const wanted = ${JSON.stringify(label)}.toLowerCase();
      const button = [...document.querySelectorAll('section[aria-labelledby="demo-heading"] button')].find((item) => item.textContent.toLowerCase().includes(wanted));
      if (!button) return [...document.querySelectorAll('section[aria-labelledby="demo-heading"] button')].map((item) => item.textContent);
      button.click();
      return true;
    })()`);
    if (picked !== true) throw new Error('no demo account matching ' + label + ': ' + JSON.stringify(picked));
    if (!(await waitFor("document.querySelector('input[autocomplete=\"one-time-code\"]')"))) {
      // Picking an account fills the phone number; the code still has to be requested.
      await key('Enter');
      if (!(await waitFor("document.querySelector('input[autocomplete=\"one-time-code\"]')"))) throw new Error('code step did not open');
    }
    await waitFor("/Development code:\\s*\\d{4,8}/.test(document.body.innerText)");
    const code = await evaluate("(document.body.innerText.match(/Development code:\\s*(\\d{4,8})/) || [])[1] || ''");
    if (!code) throw new Error('no development code on screen');
    await evaluate("document.querySelector('input[autocomplete=\"one-time-code\"]').focus()");
    await type(code);
    await key('Enter');
    if (!(await waitFor("location.pathname === '/' && document.querySelector('main h1')", 12000))) throw new Error('sign-in did not finish for ' + label);
    await sleep(500);
  };
  const close = async () => {
    try {
      await send('Browser.close');
    } catch {
      /* already gone */
    }
    await sleep(300);
    try {
      chrome.kill();
    } catch {
      /* already gone */
    }
  };
  /** Calls the listener for every protocol event. Returns a function that stops it. */
  const on = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return { on, send, once, evaluate, waitFor, size, go, key, type, shot, pdf, signIn, close, sleep };
}

module.exports = { launch, BASE };
