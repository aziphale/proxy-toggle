chrome.runtime.onStartup.addListener(restoreProxy);
chrome.runtime.onInstalled.addListener(restoreProxy);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'setProxy') {
    applyProxy(message.host, message.port, message.scheme, message.bypass, sendResponse);
    return true; // keep channel open for async response
  }
  if (message.action === 'clearProxy') {
    clearProxy(sendResponse);
    return true;
  }
});

// Supply stored credentials only when the challenger matches the configured proxy
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details.isProxy) { callback({}); return; }
    chrome.storage.local.get(['proxyUser', 'proxyPass', 'proxyEnabled', 'proxyHost', 'proxyPort'], (data) => {
      const hostMatch = details.challenger.host === data.proxyHost;
      const portMatch = details.challenger.port === parseInt(data.proxyPort, 10);
      if (data.proxyEnabled && data.proxyUser && hostMatch && portMatch) {
        callback({ authCredentials: { username: data.proxyUser, password: data.proxyPass || '' } });
      } else {
        callback({});
      }
    });
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);

function restoreProxy() {
  chrome.storage.local.get(['proxyHost', 'proxyPort', 'proxyEnabled', 'proxyScheme', 'proxyAddress', 'proxyBypass'], (data) => {
    if (!data.proxyEnabled) {
      // Explicitly clear to guarantee browser state matches storage
      clearProxy();
      return;
    }

    let host = data.proxyHost;
    let port = data.proxyPort ? parseInt(data.proxyPort, 10) : 0;

    // Fallback: migrate from old proxyAddress format
    if (!host && data.proxyAddress) {
      const match = data.proxyAddress.match(/^([^:]+):(\d+)$/);
      if (match) {
        host = match[1];
        port = parseInt(match[2], 10);
        chrome.storage.local.set({ proxyHost: host, proxyPort: String(port) });
      }
    }

    if (!host || !port) {
      // Config incomplete — clear real proxy state to stay consistent
      clearProxy();
      return;
    }
    applyProxy(host, port, data.proxyScheme || 'http', data.proxyBypass);
  });
}

function setIcon(enabled) {
  const state = enabled ? 'on' : 'off';
  chrome.action.setIcon({
    path: {
      16:  `assets/${state}-16.png`,
      32:  `assets/${state}-32.png`,
      48:  `assets/${state}-48.png`,
      128: `assets/${state}-128.png`
    }
  });
}

function parseBypass(raw) {
  const DEFAULT = ['localhost', '127.0.0.1', '[::1]'];
  if (!raw) return DEFAULT;
  const list = raw.split('\n').map(s => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT;
}

function applyProxy(host, port, scheme = 'http', bypass, callback) {
  // bypass may be omitted (restore path passes 4 args), callback is always last fn
  if (typeof bypass === 'function') { callback = bypass; bypass = undefined; }
  chrome.proxy.settings.set({
    value: {
      mode: 'fixed_servers',
      rules: {
        singleProxy: { scheme, host, port },
        bypassList: parseBypass(bypass)
      }
    },
    scope: 'regular'
  }, () => {
    if (chrome.runtime.lastError) {
      if (callback) callback({ ok: false, error: chrome.runtime.lastError.message });
      return;
    }
    setIcon(true);
    chrome.storage.local.set({ proxyEnabled: true });
    if (callback) callback({ ok: true });
  });
}

function clearProxy(callback) {
  chrome.proxy.settings.clear({ scope: 'regular' }, () => {
    if (chrome.runtime.lastError) {
      if (callback) callback({ ok: false, error: chrome.runtime.lastError.message });
      return;
    }
    setIcon(false);
    chrome.storage.local.set({ proxyEnabled: false });
    if (callback) callback({ ok: true });
  });
}
