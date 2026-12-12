const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ProxyToggleShared = require('../shared.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const noop = () => {};
const config = { host: 'localhost', port: '7890', scheme: 'http', bypass: '' };

function background(fail, data = { proxyHost: 'localhost', proxyPort: '7890', proxyEnabled: true }) {
  let listener;
  const event = { addListener: noop };
  const writes = [];
  const icons = [];
  const timers = new Map();
  let command, changed;
  const active = { levelOfControl: 'controlled_by_this_extension', value: { mode: 'fixed_servers' } };
  const runtime = { onInstalled: event, onStartup: event,
    onMessage: { addListener(fn) { listener = fn; } } };
  function storage(method, operation) {
    return (arg, cb) => {
      if (method === fail) runtime.lastError = { message: 'Storage failure' };
      cb(runtime.lastError ? undefined : operation(arg));
      delete runtime.lastError;
    };
  }
  const chrome = {
    runtime,
    commands: { onCommand: { addListener(fn) { command = fn; } } },
    tabs: { query(_, cb) { cb([{ url: 'https://www.example.org/' }]); } },
    storage: { local: {
      get: storage('get', () => ({ ...data })),
      set: storage('set', items => { Object.assign(data, items); }),
      remove: storage('remove', keys => keys.forEach(k => delete data[k]))
    } },
    proxy: { settings: {
      onChange: { addListener(fn) { changed = fn; } },
      get(_, cb) { cb(active); },
      set(value, cb) { writes.push(value); cb(); changed(active); }
    } },
    action: { setIcon({ path }, cb) { icons.push(path[16]); cb(); } },
    webRequest: { onAuthRequired: event }
  };
  vm.runInNewContext(read('background.js'), {
    chrome, ProxyToggleShared,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  return { data, writes, icons, timers, command, changed,
    send: msg => new Promise(resolve => listener(msg, {}, resolve)) };
}

test('first and repeated bypass shortcuts keep green feedback until timeout', async () => {
  const bg = background();
  for (let press = 0; press < 2; press++) {
    bg.command('02-bypass-current-site');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bg.writes.length, 1);
    assert.equal(bg.icons.at(-1), 'assets/green-on-16.png');
    assert.deepEqual([...bg.timers.values()], [1800]);
    const [restore] = bg.timers.keys();
    bg.timers.delete(restore);
    restore();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bg.icons.at(-1), 'assets/on-16.png');
  }
});

test('losing proxy control immediately interrupts shortcut feedback', async () => {
  const bg = background();
  bg.command('02-bypass-current-site');
  await new Promise(resolve => setImmediate(resolve));
  bg.changed({ levelOfControl: 'controlled_by_other_extensions' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bg.timers.size, 0);
  assert.equal(bg.icons.at(-1), 'assets/off-16.png');
});

for (const msg of [
  { action: 'saveConfig', ...config, port: '8080' },
  { action: 'saveBypass', bypass: 'example.org' },
  { action: 'toggleSiteBypass', host: 'example.org' }
]) {
  test(msg.action + ' stops before proxy changes on failed write', async () => {
    const bg = background('set');
    const result = await bg.send(msg);
    assert.equal(result.ok, false);
    assert.equal(result.errorKey, 'errStorage');
    assert.equal(result.enabled, true);
    assert.equal(bg.writes.length, 0);
  });
}

test('failed migration preserves the legacy address', async () => {
  const bg = background('set', { proxyAddress: 'localhost:7890' });
  assert.equal((await bg.send({ action: 'getState' })).errorKey, 'errStorage');
  assert.equal(bg.data.proxyAddress, 'localhost:7890');
});

test('failed reads do not return empty settings', async () => {
  assert.equal((await background('get').send({ action: 'getState' })).errorKey, 'errStorage');
});

test('successful save updates both storage and Chrome', async () => {
  const bg = background();
  const result = await bg.send({ action: 'saveConfig', ...config, port: '8080' });
  assert.equal(result.ok, true);
  assert.equal(bg.data.proxyPort, '8080');
  assert.equal(bg.writes[0].value.rules.singleProxy.port, 8080);
});

async function popup(search = '') {
  const messages = [];
  const element = () => ({
    value: '', dataset: {}, classList: { add: noop, remove: noop, toggle: noop },
    addEventListener: noop, append: noop, appendChild: noop, insertBefore: noop,
    focus: noop, setAttribute: noop, querySelectorAll: () => []
  });
  const context = vm.createContext({
    ProxyToggleShared, URLSearchParams, location: { search },
    window: { addEventListener: noop, close: noop }, requestAnimationFrame: noop,
    document: { ...element(), documentElement: {}, getElementById: element,
      querySelector: element, createElement: element },
    chrome: {
      i18n: { getMessage: key => key }, tabs: { query: (_, cb) => cb([]) },
      storage: { session: { get: (_, cb) => cb({}), remove: (_, cb) => cb() } },
      runtime: { sendMessage(msg, cb) {
        if (msg.action !== 'getState') messages.push(msg);
        cb({ ok: true, config: msg.action === 'getState' ? config : msg });
      } }
    }
  });
  const run = code => vm.runInContext(code, context);
  run(read('popup.js'));
  await new Promise(resolve => setImmediate(resolve));
  return { messages, run };
}

test('nested completion stages edits until outer save and respects cancel', async () => {
  const { run, messages } = await popup();
  const edit = "openModal(); editPort.value = '8080'; openBypassView(); chipInput.value = 'example.org'; saveBypassAction()";
  await run(edit);
  assert.equal(messages.length, 0);
  run('closeModal(); openModal()');
  assert.equal(run('editPort.value'), '7890');
  assert.equal(run('draftBypass'), '');
  await run(edit);
  await run('saveConfigAction()');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].action, 'saveConfig');
  assert.equal(messages[0].port, '8080');
  assert.equal(messages[0].bypass, 'example.org');
});

test('standalone window saves only bypass rules', async () => {
  const { run, messages } = await popup('?standalone=bypass');
  await run("chipInput.value = 'example.org'; saveBypassAction()");
  assert.deepEqual({ ...messages[0] }, { action: 'saveBypass', bypass: 'example.org' });
});
