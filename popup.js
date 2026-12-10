const Shared = ProxyToggleShared;

const urlParams = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const isStandaloneBypass = urlParams.get('standalone') === 'bypass';
if (isStandaloneBypass && document.body && document.body.classList) {
  document.body.classList.add('standalone-bypass');
}

// ── i18n ──
if (chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
  document.documentElement.lang = chrome.i18n.getUILanguage() || 'en';
}
const t = (key, ...subs) => chrome.i18n.getMessage(key, subs) || key;
document.querySelectorAll('[data-i18n]').forEach((el) => {
  el.textContent = t(el.dataset.i18n);
});
document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
  el.placeholder = t(el.dataset.i18nPh);
});
document.querySelectorAll('[data-i18n-title]').forEach((el) => {
  el.title = t(el.dataset.i18nTitle);
});
document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
  el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
});

const toggleBar     = document.getElementById('toggleBar');
const editBtn       = document.getElementById('editBtn');
const modalOverlay  = document.getElementById('editView');
const mainView      = document.querySelector('.main-view');
const editScheme    = document.getElementById('editScheme');
const editHost      = document.getElementById('editHost');
const editPort      = document.getElementById('editPort');
const editUser      = document.getElementById('eUser');
const editPass      = document.getElementById('ePass');
const editStatus    = document.getElementById('editErr');
const btnCancel     = document.getElementById('btnCancel');
const btnDone       = document.getElementById('btnDone');
const pillToast     = document.getElementById('pillToast');
const pillToastText = document.getElementById('pillToastText');
const bypassBtn     = document.getElementById('bypassBtn');
const bypassView    = document.getElementById('bypassView');
const bypassStatus  = document.getElementById('bypassErr');
const bypassCancel  = document.getElementById('bypassCancel');
const bypassSave    = document.getElementById('bypassSave');
const bypassCountEl = document.getElementById('bypassCount');
const bypassPreview = document.getElementById('bypassPreview');
const chipBox         = document.getElementById('chipBox');
const chipInput       = document.getElementById('chipInput');
const bypassImport    = document.getElementById('bypassImport');
const bypassClear     = document.getElementById('bypassClear');
const bypassFileInput = document.getElementById('bypassFileInput');
const commonDropdown  = document.getElementById('commonDropdown');
const commonToggle    = document.getElementById('commonToggle');
const commonMenu      = document.getElementById('commonMenu');
const commonMeta      = document.getElementById('commonMeta');

const MAX_IMPORT_FILE_BYTES = 1024 * 1024;
const BYPASS_DRAFT_SESSION_KEY = 'pendingBypassDraft';

let currentState = { host: '', port: '', scheme: 'http', user: '', pass: '', bypass: '', enabled: false };
let draftBypass = '';
let currentHost = '';
let isInitialized = false;
let isBusy = false;
let editSessionId = 0;
let bypassSessionId = 0;

let bypassStatusTimer = null;
function setBypassStatus(msg, { isInfo = false } = {}) {
  if (bypassStatusTimer) {
    clearTimeout(bypassStatusTimer);
    bypassStatusTimer = null;
  }
  bypassStatus.classList.toggle('is-info', Boolean(msg && isInfo));
  bypassStatus.textContent = msg || '';
  if (msg && isInfo) {
    bypassStatusTimer = setTimeout(() => {
      bypassStatus.classList.remove('is-info');
      bypassStatus.textContent = '';
      bypassStatusTimer = null;
    }, 3500);
  }
}

function sessionDraftSet(chips) {
  return new Promise((resolve) => {
    if (!chrome.storage || !chrome.storage.session) {
      resolve();
      return;
    }
    chrome.storage.session.set({ [BYPASS_DRAFT_SESSION_KEY]: [...chips] }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function sessionDraftGetAndClear() {
  return new Promise((resolve) => {
    if (!chrome.storage || !chrome.storage.session) {
      resolve(null);
      return;
    }
    chrome.storage.session.get([BYPASS_DRAFT_SESSION_KEY], (data) => {
      if (chrome.runtime.lastError || !data) {
        resolve(null);
        return;
      }
      const draft = data[BYPASS_DRAFT_SESSION_KEY];
      chrome.storage.session.remove([BYPASS_DRAFT_SESSION_KEY], () => {
        void chrome.runtime.lastError;
        resolve(draft !== undefined ? draft : null);
      });
    });
  });
}

function sendBg(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, errorKey: 'errUnknown', error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res || { ok: false, errorKey: 'errUnknown' });
    });
  });
}

// ── Init ──
const hostReadyPromise = new Promise((resolve) => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!chrome.runtime.lastError && tabs && tabs[0] && tabs[0].url) {
      currentHost = Shared.extractWebHostname(tabs[0].url);
    }
    resolve();
  });
});

sendBg({ action: 'getState' }).then(async (res) => {
  if (res && res.ok && res.config) {
    currentState = {
      host: res.config.host || '',
      port: res.config.port || '',
      scheme: res.config.scheme || 'http',
      user: res.config.user || '',
      pass: res.config.pass || '',
      bypass: res.config.bypass || '',
      enabled: Boolean(res.enabled)
    };
  }
  renderToggle();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      toggleBar.classList.remove('no-anim');
    });
  });
  if (isStandaloneBypass) {
    const pending = await sessionDraftGetAndClear();
    draftBypass = Array.isArray(pending)
      ? Shared.parseBypassList(pending).join('\n')
      : currentState.bypass;
    mainView.classList.add('hide');
    modalOverlay.classList.remove('show');
    openBypassView({ focusImport: true });
  }
  isInitialized = true;
});

function errorMessageFromRes(res) {
  if (res && res.errorKey) return t(res.errorKey);
  if (res && res.error) return res.error;
  return t('errUnknown');
}

// ── Toast & Error Feedback ──
let toastTimer = null;
function showToast(msg, { isError = false, duration = 1300 } = {}) {
  pillToastText.textContent = msg;
  pillToast.classList.toggle('is-error', Boolean(isError));
  pillToast.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    pillToast.classList.remove('show');
    toastTimer = null;
  }, duration);
}

let errorTimer = null;
function flashError(msg) {
  if (errorTimer) clearTimeout(errorTimer);
  toggleBar.classList.remove('error');
  void toggleBar.offsetWidth; // force reflow so repeated errors re-trigger shake
  toggleBar.classList.add('error');
  errorTimer = setTimeout(() => {
    toggleBar.classList.remove('error');
    errorTimer = null;
  }, 1200);
  if (msg) {
    showToast(msg, { isError: true, duration: 2200 });
  }
}

// ── Long-press current-site bypass ──
async function longPressBypass() {
  if (!isInitialized || isBusy) return;
  isBusy = true;
  try {
    await hostReadyPromise;
    const entry = Shared.siteEntryFromHost(currentHost);
    if (!entry) {
      showToast(t('siteNoHost'));
      return;
    }
    const res = await sendBg({ action: 'toggleSiteBypass', host: currentHost });
    if (res && res.ok) {
      if (typeof res.bypass === 'string') {
        currentState.bypass = res.bypass;
      }
      showToast(t(res.added ? 'siteAdded' : 'siteRemoved'));
    } else {
      flashError(errorMessageFromRes(res));
    }
  } finally {
    isBusy = false;
  }
}

// ── Toggle (short press / keyboard) & bypass (long press) ──
const LONG_PRESS_MS = 550;
let pressTimer = null;
let longPressed = false;

function cancelPressTimer() {
  if (pressTimer) {
    clearTimeout(pressTimer);
    pressTimer = null;
  }
}

function resetPressState() {
  cancelPressTimer();
  longPressed = false;
}

toggleBar.addEventListener('pointerdown', (e) => {
  if (!isInitialized || isBusy || e.button !== 0) return;
  cancelPressTimer();
  longPressed = false;
  pressTimer = setTimeout(() => {
    pressTimer = null;
    longPressed = true;
    longPressBypass();
  }, LONG_PRESS_MS);
});

toggleBar.addEventListener('pointerup', () => {
  cancelPressTimer();
  if (longPressed) {
    // Fallback reset in case browser skips firing click after pointerup
    setTimeout(() => { longPressed = false; }, 0);
  }
});
toggleBar.addEventListener('pointerleave', resetPressState);
toggleBar.addEventListener('pointercancel', resetPressState);
toggleBar.addEventListener('contextmenu', resetPressState);
window.addEventListener('blur', resetPressState);

async function handleToggleAction() {
  if (!isInitialized || isBusy) return;

  if (currentState.enabled) {
    isBusy = true;
    try {
      const res = await sendBg({ action: 'clearProxy' });
      if (res && res.ok) {
        currentState.enabled = false;
        renderToggle();
      } else {
        flashError(errorMessageFromRes(res));
      }
    } finally {
      isBusy = false;
    }
    return;
  }

  const v = Shared.validateProxyConfig(currentState);
  if (!v.ok) {
    openModal();
    return;
  }

  isBusy = true;
  try {
    const res = await sendBg({ action: 'setProxy' });
    if (res && res.ok) {
      currentState.enabled = true;
      renderToggle();
    } else if (res && res.invalidConfig) {
      openModal();
    } else {
      currentState.enabled = false;
      renderToggle();
      flashError(errorMessageFromRes(res));
    }
  } finally {
    isBusy = false;
  }
}

toggleBar.addEventListener('click', () => {
  if (longPressed) {
    longPressed = false;
    return;
  }
  handleToggleAction();
});

toggleBar.addEventListener('keydown', (e) => {
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    handleToggleAction();
  }
});

// ── Edit View ──
function updateAuthFieldsForScheme(scheme) {
  const disabled = Shared.isSocksScheme(scheme);
  editUser.disabled = disabled;
  editPass.disabled = disabled;
  const ph = disabled ? t('socksAuthUnsupported') : '';
  editUser.placeholder = ph;
  editPass.placeholder = ph;
}

function applyAutoParseHost() {
  const parsed = Shared.parseProxyHostInput(editHost.value);
  if (!parsed.ok) return false;
  editHost.value = parsed.host;
  if (parsed.scheme) {
    editScheme.value = parsed.scheme;
    updateAuthFieldsForScheme(parsed.scheme);
  }
  if (parsed.port) {
    editPort.value = parsed.port;
  }
  return true;
}

editScheme.addEventListener('change', () => {
  updateAuthFieldsForScheme(editScheme.value);
});
editHost.addEventListener('paste', () => {
  setTimeout(applyAutoParseHost, 0);
});
editHost.addEventListener('blur', applyAutoParseHost);

function isSameConfig(a, b) {
  return (
    a.scheme === b.scheme &&
    a.host === b.host &&
    a.port === b.port &&
    a.user === b.user &&
    a.pass === b.pass &&
    a.bypass === b.bypass
  );
}

async function saveConfigAction() {
  if (!isInitialized || isBusy) return;
  applyAutoParseHost();

  const v = Shared.validateProxyConfig({
    scheme: editScheme.value,
    host: editHost.value,
    port: editPort.value,
    user: editUser.value,
    pass: editPass.value,
    bypass: draftBypass
  });

  if (!v.ok) {
    editStatus.textContent = t(v.errorKey);
    return;
  }

  editStatus.textContent = '';
  if (isSameConfig(v.config, currentState)) {
    closeModal();
    return;
  }

  const session = editSessionId;
  isBusy = true;
  btnDone.disabled = true;

  try {
    const res = await sendBg({ action: 'saveConfig', ...v.config });
    if (res && res.ok) {
      currentState = {
        ...(res.config || v.config),
        enabled: Boolean(res.enabled)
      };
      renderToggle();
      if (session === editSessionId) {
        closeModal();
      }
    } else {
      if (res && typeof res.enabled === 'boolean') {
        currentState.enabled = res.enabled;
        renderToggle();
      }
      if (session === editSessionId) {
        editStatus.textContent = t('errSetFailed', errorMessageFromRes(res));
      }
    }
  } finally {
    isBusy = false;
    btnDone.disabled = false;
  }
}

editBtn.addEventListener('click', () => {
  if (!isInitialized) return;
  openModal();
});
btnCancel.addEventListener('click', closeModal);
btnDone.addEventListener('click', saveConfigAction);

[editHost, editPort, editUser, editPass].forEach((input) => {
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      saveConfigAction();
    }
  });
});

function closeBypassView() {
  bypassSessionId += 1;
  setBypassStatus('');
  setCommonMenuOpen(false);
  if (isStandaloneBypass) {
    if (typeof window.close === 'function') window.close();
    return;
  }
  bypassView.classList.remove('show');
  modalOverlay.classList.add('show');
  bypassBtn.focus();
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (bypassView.classList.contains('show')) {
    e.preventDefault();
    if (commonDropdown && commonDropdown.classList.contains('open')) {
      setCommonMenuOpen(false);
      commonToggle.focus();
    } else {
      closeBypassView();
    }
  } else if (modalOverlay.classList.contains('show')) {
    e.preventDefault();
    closeModal();
    editBtn.focus();
  }
});

function openModal() {
  editSessionId += 1;
  bypassSessionId += 1;
  editScheme.value = currentState.scheme;
  editHost.value   = currentState.host;
  editPort.value   = currentState.port;
  editUser.value   = currentState.user;
  editPass.value   = currentState.pass;
  draftBypass      = currentState.bypass;
  updateAuthFieldsForScheme(currentState.scheme);
  renderBypassBtn();
  editStatus.textContent = '';
  setBypassStatus('');
  setCommonMenuOpen(false);
  bypassView.classList.remove('show');
  mainView.classList.add('hide');
  modalOverlay.classList.add('show');
  editHost.focus();
}

function closeModal() {
  editSessionId += 1;
  bypassSessionId += 1;
  modalOverlay.classList.remove('show');
  bypassView.classList.remove('show');
  mainView.classList.remove('hide');
  editStatus.textContent = '';
  setBypassStatus('');
  setCommonMenuOpen(false);
}

// ── Bypass-list summary (config view) ──
const PREVIEW_MAX = 3;
function renderBypassBtn() {
  const items = Shared.parseBypassList(draftBypass);
  bypassCountEl.textContent = t('bypassCount', String(items.length));
  bypassPreview.innerHTML = '';
  if (!items.length) {
    const e = document.createElement('span');
    e.className = 'mini-chip empty';
    e.textContent = t('bypassEmpty');
    bypassPreview.appendChild(e);
    return;
  }
  items.slice(0, PREVIEW_MAX).forEach((v) => {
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

const COMMON_ADDRS = ['10.0.0.0/8', '192.168.0.0/16', '172.16.0.0/12', '*.local'];
const commonCheckboxes = new Map();

function setCommonMenuOpen(open) {
  if (!commonDropdown || !commonToggle) return;
  commonDropdown.classList.toggle('open', Boolean(open));
  commonToggle.setAttribute('aria-expanded', String(Boolean(open)));
}

function syncCommonMenu() {
  const selectedSet = new Set(bypassChips);
  let selectedCount = 0;
  for (const addr of COMMON_ADDRS) {
    const cb = commonCheckboxes.get(addr);
    const checked = selectedSet.has(addr);
    if (checked) selectedCount += 1;
    if (cb) cb.checked = checked;
  }
  if (commonMeta) {
    commonMeta.textContent = selectedCount ? `${selectedCount}/${COMMON_ADDRS.length}` : '';
  }
}

function updateClearButtonState() {
  if (!bypassClear) return;
  bypassClear.disabled = bypassChips.length === 0 && !chipInput.value.trim();
}

function renderChips() {
  chipBox.querySelectorAll('.chip').forEach((n) => n.remove());
  bypassChips.forEach((val) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const text = document.createElement('span');
    text.className = 'chip-text';
    text.textContent = val;
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'chip-x';
    x.textContent = '×';
    x.dataset.val = val;
    x.setAttribute('aria-label', t('ariaRemoveChip', val));
    chip.append(text, x);
    chipBox.insertBefore(chip, chipInput);
  });
  syncCommonMenu();
  updateClearButtonState();
}

function addChips(raw, { clearInput = false } = {}) {
  const added = Shared.parseBypassList(raw);
  if (added.length) {
    bypassChips = Shared.parseBypassList([...bypassChips, ...added]);
  }
  if (clearInput) chipInput.value = '';
  renderChips();
  chipBox.scrollTop = chipBox.scrollHeight;
}

chipInput.addEventListener('input', updateClearButtonState);

chipInput.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    addChips(chipInput.value, { clearInput: true });
  } else if (e.key === 'Backspace' && !chipInput.value && bypassChips.length) {
    bypassChips.pop();
    renderChips();
  }
});

chipInput.addEventListener('paste', (e) => {
  const text = (e.clipboardData || window.clipboardData).getData('text');
  if (text && /[\s,]/.test(text)) {
    e.preventDefault();
    addChips(text, { clearInput: false });
  }
});

chipBox.addEventListener('click', (e) => {
  const x = e.target.closest('.chip-x');
  if (x) {
    const prevScroll = chipBox.scrollTop;
    bypassChips = bypassChips.filter((v) => v !== x.dataset.val);
    renderChips();
    chipBox.scrollTop = prevScroll;
    chipInput.focus({ preventScroll: true });
    return;
  }
  if (e.target === chipBox) {
    chipInput.focus({ preventScroll: true });
  }
});

// Clear all & File import (with standalone window support for macOS file picker)
bypassClear.addEventListener('click', () => {
  bypassChips = [];
  chipInput.value = '';
  setBypassStatus('');
  renderChips();
  chipInput.focus({ preventScroll: true });
});

function readFileAsText(file) {
  if (file && typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('File read failed'));
    reader.readAsText(file);
  });
}

async function importBypassFile(file) {
  if (!file) return;
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    setBypassStatus(t('errImportTooLarge'));
    return;
  }
  let text = '';
  try {
    text = await readFileAsText(file);
  } catch {
    setBypassStatus(t('errImportRead'));
    return;
  }
  const imported = Shared.parseBypassFile(text);
  if (!imported.length) {
    setBypassStatus(t('errImportEmpty'));
    return;
  }
  const beforeCount = bypassChips.length;
  addChips(imported, { clearInput: false });
  const addedCount = bypassChips.length - beforeCount;
  if (addedCount > 0) {
    setBypassStatus(t('importAdded', String(addedCount)), { isInfo: true });
  } else {
    setBypassStatus(t('importNoNew'), { isInfo: true });
  }
}

function getCurrentWindowSafe() {
  return new Promise((resolve) => {
    if (!chrome.windows || typeof chrome.windows.getCurrent !== 'function') {
      resolve(null);
      return;
    }
    chrome.windows.getCurrent((win) => {
      if (chrome.runtime.lastError || !win) {
        resolve(null);
        return;
      }
      resolve(win);
    });
  });
}

bypassImport.addEventListener('click', async () => {
  if (!isInitialized || isBusy) return;
  if (
    !isStandaloneBypass &&
    chrome.runtime &&
    typeof chrome.runtime.getURL === 'function' &&
    ((chrome.windows && typeof chrome.windows.create === 'function') ||
      (chrome.tabs && typeof chrome.tabs.create === 'function'))
  ) {
    if (chipInput.value.trim()) {
      addChips(chipInput.value, { clearInput: true });
    }
    await sessionDraftSet(bypassChips);
    const url = chrome.runtime.getURL('popup.html?standalone=bypass');
    const curWin = await getCurrentWindowSafe();
    const isFullscreen = Boolean(
      curWin && (curWin.state === 'fullscreen' || curWin.state === 'locked-fullscreen')
    );

    const onOpened = (created) => {
      if (chrome.runtime.lastError || !created) {
        bypassFileInput.value = '';
        bypassFileInput.click();
        return;
      }
      if (typeof window.close === 'function') window.close();
    };

    // On macOS native fullscreen, windows.create spawns a fullscreen Space; open a tab instead.
    if (isFullscreen && chrome.tabs && typeof chrome.tabs.create === 'function') {
      chrome.tabs.create({ url, active: true }, onOpened);
      return;
    }

    if (chrome.windows && typeof chrome.windows.create === 'function') {
      const width = 340;
      const height = 520;
      const opts = { url, type: 'popup', width, height, focused: true };
      if (
        curWin &&
        typeof curWin.left === 'number' &&
        typeof curWin.top === 'number' &&
        typeof curWin.width === 'number' &&
        typeof curWin.height === 'number'
      ) {
        opts.left = Math.round(curWin.left + Math.max(0, (curWin.width - width) / 2));
        opts.top = Math.round(curWin.top + Math.max(0, (curWin.height - height) / 2));
      }
      chrome.windows.create(opts, onOpened);
      return;
    }

    if (chrome.tabs && typeof chrome.tabs.create === 'function') {
      chrome.tabs.create({ url, active: true }, onOpened);
      return;
    }
  }
  bypassFileInput.value = '';
  bypassFileInput.click();
});

bypassFileInput.addEventListener('change', () => {
  const file = bypassFileInput.files && bypassFileInput.files[0];
  bypassFileInput.value = '';
  importBypassFile(file);
});

chipBox.addEventListener('dragenter', (e) => {
  e.preventDefault();
  chipBox.classList.add('drag-over');
});
chipBox.addEventListener('dragover', (e) => {
  e.preventDefault();
  chipBox.classList.add('drag-over');
});
chipBox.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget || (typeof chipBox.contains === 'function' && !chipBox.contains(e.relatedTarget))) {
    chipBox.classList.remove('drag-over');
  }
});
chipBox.addEventListener('drop', (e) => {
  e.preventDefault();
  chipBox.classList.remove('drag-over');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  importBypassFile(file);
});

// Common-address dropdown menu with persistent checkboxes
COMMON_ADDRS.forEach((a) => {
  const item = document.createElement('label');
  item.className = 'common-item';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'common-check';
  cb.value = a;
  cb.addEventListener('change', () => {
    if (cb.checked) {
      addChips(a, { clearInput: false });
    } else {
      bypassChips = bypassChips.filter((v) => v !== a);
      renderChips();
    }
  });
  const text = document.createElement('span');
  text.textContent = a;
  item.append(cb, text);
  commonMenu.appendChild(item);
  commonCheckboxes.set(a, cb);
});

commonToggle.addEventListener('click', () => {
  setCommonMenuOpen(!commonDropdown.classList.contains('open'));
});

document.addEventListener('click', (e) => {
  if (!commonDropdown || !commonDropdown.classList.contains('open')) return;
  if (!e.target || typeof e.target.closest !== 'function' || !e.target.closest('#commonDropdown')) {
    setCommonMenuOpen(false);
  }
});

function openBypassView({ focusImport = false } = {}) {
  bypassSessionId += 1;
  setBypassStatus('');
  setCommonMenuOpen(false);
  bypassChips = Shared.parseBypassList(draftBypass);
  chipInput.value = '';
  renderChips();
  modalOverlay.classList.remove('show');
  bypassView.classList.add('show');
  if (focusImport && bypassImport) {
    bypassImport.focus();
  } else {
    chipInput.focus();
  }
}

bypassBtn.addEventListener('click', () => openBypassView());

bypassCancel.addEventListener('click', closeBypassView);

async function saveBypassAction() {
  if (!isInitialized || isBusy) return;
  setBypassStatus('');
  if (chipInput.value.trim()) {
    addChips(chipInput.value, { clearInput: true });
  }

  const nextBypass = Shared.parseBypassList(bypassChips).join('\n');
  let v = { ok: false };
  if (!isStandaloneBypass) {
    applyAutoParseHost();
    v = Shared.validateProxyConfig({
      scheme: editScheme.value,
      host: editHost.value,
      port: editPort.value,
      user: editUser.value,
      pass: editPass.value,
      bypass: nextBypass
    });
  }

  const session = bypassSessionId;
  isBusy = true;
  bypassSave.disabled = true;

  try {
    if (!isStandaloneBypass && v.ok) {
      const res = await sendBg({ action: 'saveConfig', ...v.config });
      if (res && res.ok) {
        currentState = {
          ...(res.config || v.config),
          enabled: Boolean(res.enabled)
        };
        draftBypass = currentState.bypass;
        editScheme.value = currentState.scheme;
        editHost.value = currentState.host;
        editPort.value = currentState.port;
        updateAuthFieldsForScheme(currentState.scheme);
        renderToggle();
        renderBypassBtn();
        if (session === bypassSessionId) {
          closeBypassView();
        }
      } else {
        if (res && typeof res.enabled === 'boolean') {
          currentState.enabled = res.enabled;
          renderToggle();
        }
        if (session === bypassSessionId) {
          setBypassStatus(t('errSetFailed', errorMessageFromRes(res)));
        }
      }
    } else {
      const res = await sendBg({ action: 'saveBypass', bypass: nextBypass });
      if (res && res.ok) {
        currentState.bypass = typeof res.bypass === 'string' ? res.bypass : nextBypass;
        draftBypass = currentState.bypass;
        if (typeof res.enabled === 'boolean') {
          currentState.enabled = res.enabled;
          renderToggle();
        }
        renderBypassBtn();
        if (session === bypassSessionId) {
          closeBypassView();
        }
      } else {
        if (res && typeof res.enabled === 'boolean') {
          currentState.enabled = res.enabled;
          renderToggle();
        }
        if (session === bypassSessionId) {
          setBypassStatus(t('errSetFailed', errorMessageFromRes(res)));
        }
      }
    }
  } finally {
    isBusy = false;
    bypassSave.disabled = false;
  }
}

bypassSave.addEventListener('click', saveBypassAction);

// ── Render ──
function renderToggle() {
  const on = Boolean(currentState.enabled);
  toggleBar.classList.toggle('on', on);
  toggleBar.setAttribute('aria-checked', String(on));
}
