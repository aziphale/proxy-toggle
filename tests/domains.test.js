const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('../shared.js');

for (const [host, expected] of [
  ['www.example.com', '.example.com'],
  ['www.example.com.cn', '.example.com.cn'],
  ['shop.example.co.uk', '.example.co.uk'],
  ['blog.alice.github.io', '.alice.github.io'],
  ['alice.pages.dev', '.alice.pages.dev'],
  ['github.io', 'github.io'],
  ['co.uk', 'co.uk'],
  ['localhost', 'localhost'],
  ['127.0.0.1', '127.0.0.1'],
  ['[::1]', '[::1]']
]) {
  test(host, () => {
    const entry = shared.siteEntryFromUrl('https://' + host + '/');
    assert.equal(entry, expected);
    assert.deepEqual(shared.expandBypassListForChrome(entry),
      expected.startsWith('.') ? [expected.slice(1), expected] : [expected]);
  });
}
