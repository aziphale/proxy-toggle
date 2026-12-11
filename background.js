if (typeof ProxyToggleShared === 'undefined' && typeof importScripts === 'function') {
  importScripts('shared.js');
}
const Shared = ProxyToggleShared;

const MAX_AUTH_ATTEMPTS = 5;
const AUTH_ATTEMPT_TTL_MS = 60 * 1000;
const authAttempts = new Map();

// Serialize all proxy and config mutations so rapid clicks, popup saves,
// keyboard shortcuts, and proxy.onChange events never race out of order.
let opQueue = Promise.resolve();
function enqueue(fn) {
  const run = opQueue.then(() => fn());
  opQueue = run.catch(() => {});
  return run;
}

// ── Promisified Chrome helpers with lastError checks ──
function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (data) => {
      if (chrome.runtime.lastError || !data) {
        resolve({});
        return;
      }
      resolve(data);
    });
  });
}

function storageSet(items) {
  return new Promise((resolve) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve({ ok: true });
    });
  });
}

function storageRemove(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.remove(keys, () => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve({ ok: true });
    });
  });
}

function proxyGet() {
  return new Promise((resolve) => {
    chrome.proxy.settings.get({}, (details) => {
      if (chrome.runtime.lastError || !details) {
        resolve(null);
        return;
      }
      resolve(details);
    });
  });
}

function proxySet(config) {
  return new Promise((resolve) => {
    chrome.proxy.settings.set(config, () => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve({ ok: true });
    });
  });
}

function proxyClear() {
  return new Promise((resolve) => {
    chrome.proxy.settings.clear({ scope: 'regular' }, () => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve({ ok: true });
    });
  });
}

const BADGE_DURATION_MS = 1800;
let badgeTimer = null;
let badgeSeq = 0;

// Icon updates are applied in order so a temporary gray flash cannot
// finish after a newer on/off state and leave the toolbar stuck.
let iconChain = Promise.resolve();
let iconFlashTimer = null;
let iconFlashSeq = 0;
let iconFlashRestore = null;

function applyIcon(state) {
  const run = iconChain.then(
    () =>
      new Promise((resolve) => {
        chrome.action.setIcon(
          {
            path: {
              16: `assets/${state}-16.png`,
              32: `assets/${state}-32.png`,
              48: `assets/${state}-48.png`,
              128: `assets/${state}-128.png`
            }
          },
          () => {
            void chrome.runtime.lastError;
            resolve();
          }
        );
      })
  );
  iconChain = run.catch(() => {});
  return run;
}

function cancelIconFlash({ restore = false } = {}) {
  const pending = restore ? iconFlashRestore : null;
  if (iconFlashTimer) {
    clearTimeout(iconFlashTimer);
    iconFlashTimer = null;
  }
  iconFlashSeq += 1;
  iconFlashRestore = null;
  if (pending) return applyIcon(pending);
  return Promise.resolve();
}

function setIconSafe(enabled) {
  cancelIconFlash();
  return applyIcon(enabled ? 'on' : 'off');
}

// Site-bypass shortcut feedback. The off artwork is the gray icon.
// Show it for the same brief window the old badge used, then restore
// the real on/off icon. No checkmark badge.
function flashGrayIcon(proxyEnabled) {
  cancelIconFlash();
  const seq = ++iconFlashSeq;
  iconFlashRestore = proxyEnabled ? 'on' : 'off';
  iconFlashTimer = setTimeout(() => {
    if (seq !== iconFlashSeq) return;
    iconFlashTimer = null;
    const restore = iconFlashRestore;
    iconFlashRestore = null;
    if (restore) applyIcon(restore);
  }, BADGE_DURATION_MS);
  return Promise.all([clearBadgeSafe(), applyIcon('off')]);
}

function clearBadgeSafe() {
  if (badgeTimer) {
    clearTimeout(badgeTimer);
    badgeTimer = null;
  }
  badgeSeq += 1;
  return new Promise((resolve) => {
    if (!chrome.action || typeof chrome.action.setBadgeText !== 'function') {
      resolve();
      return;
    }
    chrome.action.setBadgeText({ text: '' }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function flashBadge(text, { variant = 'success', proxyEnabled = false } = {}) {
  // A failure badge is separate from the gray success flash. If that flash
  // is still showing, put the real icon back so the red mark is not drawn
  // on the temporary gray icon.
  const prelude = variant === 'error' ? cancelIconFlash({ restore: true }) : Promise.resolve();

  if (!chrome.action || typeof chrome.action.setBadgeText !== 'function') {
    return prelude;
  }

  if (badgeTimer) {
    clearTimeout(badgeTimer);
    badgeTimer = null;
  }
  const seq = ++badgeSeq;

  let bg = '#222222';
  let fg = '#ffffff';
  if (variant === 'error') {
    bg = '#c62828';
    fg = '#ffffff';
  } else if (variant === 'muted') {
    bg = '#76767d';
    fg = '#ffffff';
  } else if (proxyEnabled) {
    bg = '#ffffff';
    fg = '#111111';
  }

  const tasks = [];
  if (typeof chrome.action.setBadgeBackgroundColor === 'function') {
    tasks.push(
      new Promise((resolve) => {
        chrome.action.setBadgeBackgroundColor({ color: bg }, () => {
          void chrome.runtime.lastError;
          resolve();
        });
      })
    );
  }
  if (typeof chrome.action.setBadgeTextColor === 'function') {
    tasks.push(
      new Promise((resolve) => {
        chrome.action.setBadgeTextColor({ color: fg }, () => {
          void chrome.runtime.lastError;
          resolve();
        });
      })
    );
  }
  tasks.push(
    new Promise((resolve) => {
      chrome.action.setBadgeText({ text }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    })
  );

  badgeTimer = setTimeout(() => {
    if (seq !== badgeSeq) return;
    badgeTimer = null;
    clearBadgeSafe();
  }, BADGE_DURATION_MS);

  return prelude.then(() => Promise.all(tasks));
}

function queryActiveTab() {
  return new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.query) {
      resolve(null);
      return;
    }
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
      if (chrome.runtime.lastError || !tabs || !tabs.length) {
        resolve(null);
        return;
      }
      resolve(tabs[0]);
    });
  });
}

// ── State & Control Helpers ──
function isControlledFixedServers(details) {
  return Boolean(
    details &&
    details.levelOfControl === 'controlled_by_this_extension' &&
    details.value &&
    details.value.mode === 'fixed_servers'
  );
}

function controlErrorKey(details) {
  const loc = details && details.levelOfControl;
  if (loc === 'controlled_by_other_extensions') return 'errControlledByOther';
  if (loc === 'not_controllable') return 'errNotControllable';
  return 'errApplyFailed';
}

async function readStoredConfigWithMigration() {
  const data = await storageGet([
    'proxyHost',
    'proxyPort',
    'proxyScheme',
    'proxyEnabled',
    'proxyUser',
    'proxyPass',
    'proxyBypass',
    'proxyAddress'
  ]);

  let host = typeof data.proxyHost === 'string' ? data.proxyHost : '';
  let port = typeof data.proxyPort === 'string'
    ? data.proxyPort
    : (typeof data.proxyPort === 'number' ? String(data.proxyPort) : '');

  // One-time migration from legacy proxyAddress format
  if (!host && !port && data.proxyAddress) {
    const migrated = Shared.migrateLegacyProxyAddress(data.proxyAddress);
    if (migrated) {
      host = migrated.host;
      port = migrated.port;
      await storageSet({ proxyHost: host, proxyPort: port });
      await storageRemove(['proxyAddress']);
    }
  }

  const scheme = Shared.isValidScheme(data.proxyScheme)
    ? data.proxyScheme.toLowerCase()
    : 'http';

  return {
    scheme,
    host,
    port,
    user: typeof data.proxyUser === 'string' ? data.proxyUser : '',
    pass: typeof data.proxyPass === 'string' ? data.proxyPass : '',
    bypass: Shared.parseBypassList(data.proxyBypass).join('\n'),
    enabled: Boolean(data.proxyEnabled)
  };
}

// ── Core Serialized Operations ──
async function applyProxyInternal(validatedConfig) {
  const setRes = await proxySet({
    value: {
      mode: 'fixed_servers',
      rules: {
        singleProxy: {
          scheme: validatedConfig.scheme,
          host: validatedConfig.host,
          port: validatedConfig.portNum
        },
        bypassList: Shared.expandBypassListForChrome(validatedConfig.bypass)
      }
    },
    scope: 'regular'
  });

  if (!setRes.ok) {
    return { ok: false, errorKey: 'errApplyFailed', error: setRes.error };
  }

  const details = await proxyGet();
  if (!isControlledFixedServers(details)) {
    // Do not leave our inactive regular-scope rule behind when another source wins
    await proxyClear();
    await setIconSafe(false);
    await storageSet({ proxyEnabled: false });
    return { ok: false, errorKey: controlErrorKey(details) };
  }

  await setIconSafe(true);
  await storageSet({ proxyEnabled: true });
  return { ok: true };
}

async function clearProxyInternal() {
  const clearRes = await proxyClear();
  if (!clearRes.ok) {
    return { ok: false, errorKey: 'errClearFailed', error: clearRes.error };
  }
  await setIconSafe(false);
  await storageSet({ proxyEnabled: false });
  return { ok: true };
}

async function syncFromProxyDetails(details) {
  const active = isControlledFixedServers(details);
  await setIconSafe(active);
  const data = await storageGet(['proxyEnabled']);
  if (Boolean(data.proxyEnabled) !== active) {
    await storageSet({ proxyEnabled: active });
  }
}

async function getSyncedStateInternal() {
  const [stored, details] = await Promise.all([
    readStoredConfigWithMigration(),
    proxyGet()
  ]);
  const active = isControlledFixedServers(details);
  await setIconSafe(active);
  if (stored.enabled !== active) {
    await storageSet({ proxyEnabled: active });
  }
  return {
    ok: true,
    enabled: active,
    config: {
      scheme: stored.scheme,
      host: stored.host,
      port: stored.port,
      user: stored.user,
      pass: stored.pass,
      bypass: stored.bypass
    }
  };
}

async function restoreProxyInternal() {
  await clearBadgeSafe();
  const stored = await readStoredConfigWithMigration();
  if (!stored.enabled) {
    await clearProxyInternal();
    return;
  }
  const v = Shared.validateProxyConfig(stored);
  if (!v.ok) {
    await clearProxyInternal();
    return;
  }
  await applyProxyInternal(v.config);
}

async function enableProxyInternal(override) {
  const stored = await readStoredConfigWithMigration();
  const candidate = override && (override.host !== undefined || override.port !== undefined)
    ? {
        scheme: override.scheme !== undefined ? override.scheme : stored.scheme,
        host: override.host,
        port: override.port,
        user: stored.user,
        pass: stored.pass,
        bypass: override.bypass !== undefined ? override.bypass : stored.bypass
      }
    : stored;

  const v = Shared.validateProxyConfig(candidate);
  if (!v.ok) {
    return { ok: false, errorKey: v.errorKey, invalidConfig: true };
  }
  return applyProxyInternal(v.config);
}

async function saveConfigInternal(rawConfig) {
  const v = Shared.validateProxyConfig(rawConfig);
  if (!v.ok) {
    return { ok: false, errorKey: v.errorKey };
  }

  const prev = await readStoredConfigWithMigration();
  const wasActive = isControlledFixedServers(await proxyGet());

  // Persist first so onAuthRequired immediately sees updated host/port/credentials
  await storageSet({
    proxyScheme: v.config.scheme,
    proxyHost: v.config.host,
    proxyPort: v.config.port,
    proxyUser: v.config.user,
    proxyPass: v.config.pass,
    proxyBypass: v.config.bypass
  });
  await storageRemove(['proxyAddress']);

  if (wasActive) {
    const applyRes = await applyProxyInternal(v.config);
    if (!applyRes.ok) {
      const stillActive = isControlledFixedServers(await proxyGet());
      await storageSet({
        proxyScheme: prev.scheme,
        proxyHost: prev.host,
        proxyPort: prev.port,
        proxyUser: prev.user,
        proxyPass: prev.pass,
        proxyBypass: prev.bypass,
        proxyEnabled: stillActive
      });
      await setIconSafe(stillActive);
      return {
        ok: false,
        errorKey: applyRes.errorKey,
        error: applyRes.error,
        enabled: stillActive
      };
    }
  }

  return {
    ok: true,
    config: {
      scheme: v.config.scheme,
      host: v.config.host,
      port: v.config.port,
      user: v.config.user,
      pass: v.config.pass,
      bypass: v.config.bypass
    },
    enabled: wasActive
  };
}

async function saveBypassInternal(rawBypass) {
  const prev = await readStoredConfigWithMigration();
  const wasActive = isControlledFixedServers(await proxyGet());
  const nextBypass = Shared.parseBypassList(rawBypass).join('\n');

  await storageSet({ proxyBypass: nextBypass });

  if (wasActive) {
    const v = Shared.validateProxyConfig({ ...prev, bypass: nextBypass });
    if (!v.ok) {
      await storageSet({ proxyBypass: prev.bypass });
      return { ok: false, errorKey: v.errorKey, enabled: wasActive };
    }
    const applyRes = await applyProxyInternal(v.config);
    if (!applyRes.ok) {
      const stillActive = isControlledFixedServers(await proxyGet());
      await storageSet({ proxyBypass: prev.bypass, proxyEnabled: stillActive });
      await setIconSafe(stillActive);
      return {
        ok: false,
        errorKey: applyRes.errorKey,
        error: applyRes.error,
        enabled: stillActive
      };
    }
  }

  return { ok: true, bypass: nextBypass, enabled: wasActive };
}

async function updateBypassInternal({ mode, host }) {
  let entry = '';
  if (host !== undefined) {
    entry = Shared.siteEntryFromHost(host);
  } else {
    const tab = await queryActiveTab();
    entry = Shared.siteEntryFromUrl(tab && tab.url);
  }

  if (!entry) {
    return { ok: false, errorKey: 'siteNoHost' };
  }

  const prev = await readStoredConfigWithMigration();
  const wasActive = isControlledFixedServers(await proxyGet());
  const lines = Shared.parseBypassList(prev.bypass);
  const inList = lines.includes(entry);

  if (mode === 'addOnly' && inList) {
    return {
      ok: true,
      added: false,
      alreadyPresent: true,
      entry,
      bypass: lines.join('\n'),
      enabled: wasActive
    };
  }

  const nextLines = inList ? lines.filter((h) => h !== entry) : [...lines, entry];
  const nextBypass = nextLines.join('\n');

  await storageSet({ proxyBypass: nextBypass });

  if (wasActive) {
    const v = Shared.validateProxyConfig({ ...prev, bypass: nextBypass });
    if (!v.ok) {
      await storageSet({ proxyBypass: prev.bypass });
      return { ok: false, errorKey: v.errorKey, enabled: wasActive };
    }
    const applyRes = await applyProxyInternal(v.config);
    if (!applyRes.ok) {
      await storageSet({ proxyBypass: prev.bypass });
      return { ok: false, errorKey: applyRes.errorKey, error: applyRes.error, enabled: false };
    }
  }

  return { ok: true, added: !inList, entry, bypass: nextBypass, enabled: wasActive };
}

// ── Event Listeners ──
chrome.runtime.onStartup.addListener(() => {
  enqueue(restoreProxyInternal);
});

chrome.runtime.onInstalled.addListener(() => {
  enqueue(restoreProxyInternal);
});

if (chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.onChange) {
  chrome.proxy.settings.onChange.addListener((details) => {
    enqueue(() => syncFromProxyDetails(details));
  });
}

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (command === '01-toggle-proxy') {
      enqueue(async () => {
        const details = await proxyGet();
        const res = isControlledFixedServers(details)
          ? await clearProxyInternal()
          : await enableProxyInternal();
        if (res && res.ok) {
          await clearBadgeSafe();
        } else {
          await flashBadge('!', { variant: 'error' });
        }
        return res;
      });
    } else if (command === '02-bypass-current-site') {
      enqueue(async () => {
        const res = await updateBypassInternal({ mode: 'addOnly' });
        if (!res || !res.ok) {
          await flashBadge('!', { variant: 'error' });
        } else {
          await flashGrayIcon(Boolean(res.enabled));
        }
        return res;
      });
    }
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  const respond = (promise) => {
    promise
      .then((res) => sendResponse(res))
      .catch(() => sendResponse({ ok: false, errorKey: 'errUnknown' }));
    return true;
  };

  if (message.action === 'getState') {
    return respond(enqueue(getSyncedStateInternal));
  }
  if (message.action === 'setProxy') {
    return respond(enqueue(() => enableProxyInternal(message)));
  }
  if (message.action === 'clearProxy') {
    return respond(enqueue(clearProxyInternal));
  }
  if (message.action === 'saveConfig') {
    return respond(enqueue(() => saveConfigInternal(message)));
  }
  if (message.action === 'saveBypass') {
    return respond(enqueue(() => saveBypassInternal(message.bypass)));
  }
  if (message.action === 'toggleSiteBypass') {
    return respond(enqueue(() => updateBypassInternal({ mode: 'toggle', host: message.host })));
  }

  return false;
});

// ── Proxy HTTP 407 Authentication ──
function pruneAuthAttempts(now) {
  for (const [reqId, entry] of authAttempts) {
    if (now - entry.ts > AUTH_ATTEMPT_TTL_MS) {
      authAttempts.delete(reqId);
    }
  }
}

function clearAuthAttempt(details) {
  if (details && details.requestId !== undefined) {
    authAttempts.delete(details.requestId);
  }
}

if (chrome.webRequest.onCompleted) {
  chrome.webRequest.onCompleted.addListener(clearAuthAttempt, { urls: ['<all_urls>'] });
}
if (chrome.webRequest.onErrorOccurred) {
  chrome.webRequest.onErrorOccurred.addListener(clearAuthAttempt, { urls: ['<all_urls>'] });
}

chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      try {
        if (typeof callback === 'function') callback(res);
      } catch {
        /* ignore callback failure */
      }
    };

    try {
      if (!details || !details.isProxy || !details.challenger) {
        finish({});
        return;
      }

      const reqId = details.requestId;
      const now = Date.now();
      pruneAuthAttempts(now);

      if (reqId !== undefined && reqId !== null) {
        const prev = authAttempts.get(reqId);
        const attemptCount = prev ? prev.count + 1 : 1;
        if (attemptCount > MAX_AUTH_ATTEMPTS) {
          authAttempts.delete(reqId);
          finish({});
          return;
        }
        authAttempts.set(reqId, { count: attemptCount, ts: now });
      }

      chrome.storage.local.get(
        ['proxyUser', 'proxyPass', 'proxyEnabled', 'proxyHost', 'proxyPort', 'proxyScheme'],
        (data) => {
          try {
            if (chrome.runtime.lastError || !data) {
              finish({});
              return;
            }
            if (!data.proxyEnabled || !data.proxyUser || Shared.isSocksScheme(data.proxyScheme)) {
              finish({});
              return;
            }

            const challengerHost = Shared.canonicalizeHost(details.challenger.host);
            const storedHost = Shared.canonicalizeHost(data.proxyHost);
            const portRes = Shared.validatePort(data.proxyPort);

            if (
              challengerHost &&
              storedHost &&
              challengerHost === storedHost &&
              portRes.ok &&
              details.challenger.port === portRes.portNum
            ) {
              finish({
                authCredentials: {
                  username: data.proxyUser,
                  password: data.proxyPass || ''
                }
              });
              return;
            }
            finish({});
          } catch {
            finish({});
          }
        }
      );
    } catch {
      finish({});
    }
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);
