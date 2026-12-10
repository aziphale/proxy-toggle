// ── i18n ──
const t = (key, ...subs) => chrome.i18n.getMessage(key, subs) || key;
document.querySelectorAll('[data-i18n]').forEach(el => {
  el.textContent = t(el.dataset.i18n);
});
document.querySelectorAll('[data-i18n-ph]').forEach(el => {
  el.placeholder = t(el.dataset.i18nPh);
});
document.querySelectorAll('[data-i18n-title]').forEach(el => {
  el.title = t(el.dataset.i18nTitle);
});

const toggleBar   = document.getElementById('toggleBar');
const editBtn     = document.getElementById('editBtn');
const modalOverlay = document.getElementById('editView');
const mainView    = document.querySelector('.main-view');
const editNameEl  = document.getElementById('editName');
const editScheme  = document.getElementById('editScheme');
const editHost    = document.getElementById('editHost');
const editPort    = document.getElementById('editPort');
const editUser    = document.getElementById('eUser');
const editPass    = document.getElementById('ePass');
const editBypass  = document.getElementById('editBypass');
const editStatus  = document.getElementById('editErr');
const btnCancel   = document.getElementById('btnCancel');
const btnSave     = document.getElementById('btnSave');
const pillToast   = document.getElementById('pillToast');
const bypassBtn     = document.getElementById('bypassBtn');
const bypassView    = document.getElementById('bypassView');
const bypassCancel  = document.getElementById('bypassCancel');
const bypassDone    = document.getElementById('bypassDone');
const bypassCountEl = document.getElementById('bypassCount');
const bypassPreview = document.getElementById('bypassPreview');
const chipBox       = document.getElementById('chipBox');
const chipInput     = document.getElementById('chipInput');
const commonList    = document.getElementById('commonList');

const DEFAULT_BYPASS = 'localhost\n127.0.0.1\n[::1]';
let currentState = { name: '', host: '', port: '', scheme: 'http', user: '', pass: '', bypass: DEFAULT_BYPASS, enabled: false };
let currentHost = ''; // hostname of the active tab (empty for non-web pages)

// ── Init ──
chrome.storage.local.get(['proxyName', 'proxyHost', 'proxyPort', 'proxyScheme', 'proxyEnabled', 'proxyUser', 'proxyPass', 'proxyBypass'], (data) => {
  currentState.name    = data.proxyName || '';
  currentState.host    = data.proxyHost || '';
  currentState.port    = data.proxyPort || '';
  currentState.scheme  = data.proxyScheme || 'http';
  currentState.user    = data.proxyUser || '';
  currentState.pass    = data.proxyPass || '';
  currentState.bypass  = data.proxyBypass || DEFAULT_BYPASS;
  currentState.enabled = !!data.proxyEnabled;

  // Migrate from old proxyAddress format
  if (!currentState.host && !currentState.port) {
    chrome.storage.local.get(['proxyAddress'], ({ proxyAddress }) => {
      if (proxyAddress) {
        const m = proxyAddress.match(/^([^:]+):(\d+)$/);
        if (m) {
          currentState.host = m[1];
          currentState.port = m[2];
          chrome.storage.local.set({ proxyHost: m[1], proxyPort: m[2] });
        }
      }
      renderToggle();
    });
  } else {
    renderToggle();
  }
});

// ── Current-site bypass ──
// Resolve the active tab's hostname (only meaningful for http/https pages).
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const url = tabs && tabs[0] && tabs[0].url;
  if (url) {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') currentHost = u.hostname;
    } catch { /* opaque or invalid URL — leave empty */ }
  }
});

// Split raw text into address entries on any whitespace or comma.
function splitList(s) {
  return s.split(/[\s,]+/).filter(Boolean);
}
function bypassLines() {
  return splitList(currentState.bypass);
}

// Second-level labels that commonly sit under a country-code TLD to form a
// two-level public suffix — "com" in com.cn, "co" in co.uk, "ne" in ne.jp, etc.
const SLD_LABELS = new Set([
  'com', 'net', 'org', 'edu', 'gov', 'co', 'ac', 'or', 'ne', 'go', 'me', 'sch', 'ltd', 'plc'
]);

function isIpHost(h) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.startsWith('[') || h.includes(':');
}

// Reduce a hostname to its registrable domain (eTLD+1). Without a full public
// suffix list, treat "<2-letter ccTLD> preceded by a common second-level label"
// as a two-level suffix and keep three labels. This covers co.uk / com.cn /
// ne.jp / com.ar / co.il alike, and always errs toward keeping an extra label —
// so we never emit a bare public suffix like ".com.ar".
function registrableDomain(host) {
  const parts = host.split('.');
  if (parts.length <= 2) return host;                       // example.com
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  const twoLevelSuffix = tld.length === 2 && SLD_LABELS.has(sld);
  return parts.slice(twoLevelSuffix ? -3 : -2).join('.');
}

// The bypass entry representing "the whole domain" for the current site.
// Leading-dot form matches the apex and every subdomain in Chrome's bypass rules.
function siteEntry() {
  if (!currentHost) return '';
  // IPs and single-label hosts: a domain suffix is meaningless — use the literal host.
  if (isIpHost(currentHost) || !currentHost.includes('.')) return currentHost;
  return '.' + registrableDomain(currentHost);
}

// Show a transient message on the pill (1.3s), then fade out.
let toastTimer = null;
function showToast(msg) {
  pillToast.textContent = msg;
  pillToast.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => pillToast.classList.remove('show'), 1300);
}

// Long-press on the pill toggles the current site in the bypass list.
function longPressBypass() {
  const entry = siteEntry();
  if (!entry) { showToast(t('siteNoHost')); return; }
  const lines = bypassLines();
  const inList = lines.includes(entry);
  const next = inList ? lines.filter(h => h !== entry) : [...lines, entry];
  const nextBypass = next.join('\n');
  const prevBypass = currentState.bypass;
  currentState.bypass = nextBypass;

  const done = () => showToast(t(inList ? 'siteRemoved' : 'siteAdded'));

  if (currentState.enabled) {
    // Re-apply so the new bypass list takes effect immediately.
    chrome.runtime.sendMessage({
      action: 'setProxy',
      host: currentState.host,
      port: parseInt(currentState.port, 10),
      scheme: currentState.scheme,
      bypass: nextBypass
    }, (res) => {
      if (res && res.ok) {
        chrome.storage.local.set({ proxyBypass: nextBypass });
        done();
      } else {
        currentState.bypass = prevBypass; // rollback
        showToast(t('errUnknown'));
      }
    });
  } else {
    chrome.storage.local.set({ proxyBypass: nextBypass });
    done();
  }
}

// ── Toggle (short press) & bypass (long press) ──
const LONG_PRESS_MS = 550;
let pressTimer = null;
let longPressed = false;

toggleBar.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return; // primary button only — ignore right/middle click
  longPressed = false;
  pressTimer = setTimeout(() => {
    longPressed = true;
    longPressBypass();
  }, LONG_PRESS_MS);
});
function cancelPress() {
  if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
}
toggleBar.addEventListener('pointerup', cancelPress);
toggleBar.addEventListener('pointerleave', cancelPress);
toggleBar.addEventListener('pointercancel', cancelPress);

toggleBar.addEventListener('click', () => {
  if (longPressed) { longPressed = false; return; } // consume the click after a long press
  if (currentState.enabled) {
    chrome.runtime.sendMessage({ action: 'clearProxy' }, (res) => {
      if (res && res.ok) {
        currentState.enabled = false;
        renderToggle();
      } else {
        flashError();
      }
    });
  } else {
    if (!currentState.host || !currentState.port) {
      openModal();
      return;
    }
    const port = parseInt(currentState.port, 10);
    if (port < 1 || port > 65535) {
      openModal();
      return;
    }
    chrome.runtime.sendMessage({
      action: 'setProxy',
      host: currentState.host,
      port: port,
      scheme: currentState.scheme,
      bypass: currentState.bypass
    }, (res) => {
      if (res && res.ok) {
        currentState.enabled = true;
        renderToggle();
      } else {
        flashError();
      }
    });
  }
});

// ── Edit View ──
editBtn.addEventListener('click', openModal);

btnCancel.addEventListener('click', closeModal);

btnSave.addEventListener('click', () => {
  const name   = editNameEl.value.trim();
  const scheme = editScheme.value;
  const host   = editHost.value.trim();
  const port   = editPort.value.trim();

  if (!host) {
    editStatus.textContent = t('errHostRequired');
    return;
  }

  if (!port || !/^\d+$/.test(port)) {
    editStatus.textContent = t('errPortInvalid');
    return;
  }

  const portNum = parseInt(port, 10);
  if (portNum < 1 || portNum > 65535) {
    editStatus.textContent = t('errPortRange');
    return;
  }

  const user   = editUser.value.trim();
  const pass   = editPass.value;
  const bypass = editBypass.value;

  function commitSave() {
    currentState.name   = name;
    currentState.scheme = scheme;
    currentState.host   = host;
    currentState.port   = port;
    currentState.user   = user;
    currentState.pass   = pass;
    currentState.bypass = bypass;
    chrome.storage.local.set({
      proxyName: name, proxyScheme: scheme,
      proxyHost: host, proxyPort: port,
      proxyUser: user, proxyPass: pass,
      proxyBypass: bypass,
      proxyAddress: `${host}:${port}`
    });
    closeModal();
  }

  if (currentState.enabled) {
    chrome.runtime.sendMessage({ action: 'setProxy', host, port: portNum, scheme, bypass }, (res) => {
      if (res && res.ok) {
        commitSave();
      } else {
        editStatus.textContent = t('errSetFailed', (res && res.error) || t('errUnknown'));
      }
    });
  } else {
    commitSave();
  }
});

function openModal() {
  editNameEl.value = currentState.name;
  editScheme.value = currentState.scheme;
  editHost.value   = currentState.host;
  editPort.value   = currentState.port;
  editUser.value   = currentState.user;
  editPass.value   = currentState.pass;
  editBypass.value = currentState.bypass;
  renderBypassBtn();
  editStatus.textContent = '';
  bypassView.classList.remove('show');
  mainView.classList.add('hide');
  modalOverlay.classList.add('show');
  editNameEl.focus();
}

function closeModal() {
  modalOverlay.classList.remove('show');
  bypassView.classList.remove('show');
  mainView.classList.remove('hide');
  editStatus.textContent = '';
}

// ── Bypass-list summary (config view) ──
// The hidden #editBypass textarea stays the canonical string the config Save reads.
const PREVIEW_MAX = 3;
function renderBypassBtn() {
  const items = splitList(editBypass.value);
  bypassCountEl.textContent = t('bypassCount', String(items.length));
  bypassPreview.innerHTML = '';
  if (!items.length) {
    const e = document.createElement('span');
    e.className = 'mini-chip empty';
    e.textContent = t('bypassEmpty');
    bypassPreview.appendChild(e);
    return;
  }
  items.slice(0, PREVIEW_MAX).forEach(v => {
    const c = document.createElement('span');
    c.className = 'mini-chip';
    c.textContent = v;
    bypassPreview.appendChild(c);
  });
  if (items.length > PREVIEW_MAX) {
    const m = document.createElement('span');
    m.className = 'mini-chip more';
    m.textContent = '+' + (items.length - PREVIEW_MAX);
    bypassPreview.appendChild(m);
  }
}

// ── Chip editor (bypass view) ──
let bypassChips = [];

function renderChips() {
  chipBox.querySelectorAll('.chip').forEach(n => n.remove());
  bypassChips.forEach(val => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const text = document.createElement('span');
    text.className = 'chip-text';
    text.textContent = val;
    const x = document.createElement('span');
    x.className = 'chip-x';
    x.textContent = '×';
    x.dataset.val = val;
    chip.append(text, x);
    chipBox.insertBefore(chip, chipInput);
  });
}

// Accept whitespace/comma-separated input; dedupe against existing chips.
function addChips(raw) {
  splitList(raw).forEach(v => {
    if (!bypassChips.includes(v)) bypassChips.push(v);
  });
  chipInput.value = '';
  renderChips();
  chipBox.scrollTop = chipBox.scrollHeight; // keep the input row in view
}

chipInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    addChips(chipInput.value);
  } else if (e.key === 'Backspace' && !chipInput.value && bypassChips.length) {
    bypassChips.pop();
    renderChips();
  }
});
chipInput.addEventListener('paste', (e) => {
  const text = (e.clipboardData || window.clipboardData).getData('text');
  if (text && /[\s,]/.test(text)) { e.preventDefault(); addChips(text); }
});
chipBox.addEventListener('click', (e) => {
  const x = e.target.closest('.chip-x');
  if (x) { bypassChips = bypassChips.filter(v => v !== x.dataset.val); renderChips(); }
  chipInput.focus();
});

// Common-address quick-add suggestions.
const COMMON_ADDRS = ['10.0.0.0/8', '192.168.0.0/16', '172.16.0.0/12', '*.local'];
COMMON_ADDRS.forEach(a => {
  const b = document.createElement('span');
  b.className = 'common-chip';
  b.textContent = '＋ ' + a;
  b.addEventListener('click', () => { addChips(a); chipInput.focus(); });
  commonList.appendChild(b);
});

bypassBtn.addEventListener('click', () => {
  bypassChips = splitList(editBypass.value);
  chipInput.value = '';
  renderChips();
  // Match the config view's current height so switching views doesn't resize the popup;
  // the chip box (flex:1) absorbs the difference and scrolls internally.
  bypassView.style.height = modalOverlay.offsetHeight + 'px';
  modalOverlay.classList.remove('show');
  bypassView.classList.add('show');
  chipInput.focus();
});
bypassCancel.addEventListener('click', () => {          // discard: don't touch editBypass
  bypassView.classList.remove('show');
  modalOverlay.classList.add('show');
});
bypassDone.addEventListener('click', () => {
  if (chipInput.value.trim()) addChips(chipInput.value); // fold pending text into a chip
  editBypass.value = bypassChips.join('\n');
  renderBypassBtn();
  bypassView.classList.remove('show');
  modalOverlay.classList.add('show');
});

function flashError() {
  toggleBar.classList.add('error');
  setTimeout(() => toggleBar.classList.remove('error'), 1200);
}

// ── Render ──
function renderToggle() {
  if (currentState.enabled) {
    toggleBar.classList.add('on');
  } else {
    toggleBar.classList.remove('on');
  }
}
