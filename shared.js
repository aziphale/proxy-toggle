(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.ProxyToggleShared = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const VALID_SCHEMES = Object.freeze(['http', 'https', 'socks5', 'socks4']);
  const SLD_LABELS = new Set([
    'com', 'net', 'org', 'edu', 'gov', 'co', 'ac', 'or', 'ne', 'go', 'me', 'sch', 'ltd', 'plc'
  ]);
  const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;

  function isValidScheme(scheme) {
    return typeof scheme === 'string' && VALID_SCHEMES.includes(scheme.toLowerCase());
  }

  function isSocksScheme(scheme) {
    if (typeof scheme !== 'string') return false;
    const s = scheme.toLowerCase();
    return s === 'socks4' || s === 'socks5';
  }

  function isIpHost(host) {
    return typeof host === 'string' && (
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.startsWith('[') ||
      host.includes(':')
    );
  }

  function validatePort(rawPort) {
    let str = '';
    if (typeof rawPort === 'number') {
      if (!Number.isInteger(rawPort)) return { ok: false, errorKey: 'errPortInvalid' };
      str = String(rawPort);
    } else if (typeof rawPort === 'string') {
      str = rawPort.trim();
    } else {
      return { ok: false, errorKey: 'errPortInvalid' };
    }

    if (!/^\d+$/.test(str)) {
      return { ok: false, errorKey: 'errPortInvalid' };
    }
    const portNum = parseInt(str, 10);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return { ok: false, errorKey: 'errPortRange' };
    }
    return { ok: true, portNum, portStr: String(portNum) };
  }

  function canonicalizeHost(rawHost) {
    if (typeof rawHost !== 'string') return '';
    const trimmed = rawHost.trim();
    if (!trimmed || /\s/.test(trimmed) || /[@/?#%]/.test(trimmed)) return '';

    const bracketMatch = trimmed.match(/^\[([^\]]+)\]$/);
    const colonCount = (trimmed.match(/:/g) || []).length;
    let candidate = '';

    if (bracketMatch) {
      candidate = trimmed;
    } else if (trimmed.includes('[') || trimmed.includes(']')) {
      return '';
    } else if (colonCount > 1) {
      // Bare IPv6 address — wrap in brackets for URL canonicalization
      candidate = `[${trimmed}]`;
    } else {
      if (trimmed.includes(':') || /^\d+$/.test(trimmed) || trimmed.startsWith('.') || trimmed.includes('..')) {
        return '';
      }
      candidate = trimmed.replace(/\.$/, '');
      if (!candidate) return '';
    }

    try {
      const u = new URL('http://' + candidate);
      if (
        u.username !== '' ||
        u.password !== '' ||
        u.port !== '' ||
        u.pathname !== '/' ||
        u.search !== '' ||
        u.hash !== '' ||
        !u.hostname
      ) {
        return '';
      }
      if (u.hostname.startsWith('[') && u.hostname.endsWith(']')) {
        return u.hostname.slice(1, -1);
      }
      if (u.hostname.includes('%') || u.hostname.startsWith('.') || u.hostname.includes('..')) {
        return '';
      }
      const host = u.hostname.replace(/\.$/, '');
      if (!host) return '';
      const labels = host.split('.');
      for (let i = 0; i < labels.length; i++) {
        if (!HOST_LABEL_RE.test(labels[i])) return '';
      }
      return host;
    } catch {
      return '';
    }
  }

  function parseProxyHostInput(rawInput) {
    if (typeof rawInput !== 'string' || !rawInput.trim()) {
      return { ok: false, errorKey: 'errHostRequired' };
    }
    const trimmed = rawInput.trim();
    if (/\s/.test(trimmed)) {
      return { ok: false, errorKey: 'errHostInvalid' };
    }

    let scheme = null;
    let rest = trimmed;
    const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/);
    if (schemeMatch) {
      scheme = schemeMatch[1].toLowerCase();
      if (!isValidScheme(scheme)) {
        return { ok: false, errorKey: 'errSchemeInvalid' };
      }
      rest = schemeMatch[2];
    }

    // Strip path, query, and fragment before extracting authority
    let cut = rest.length;
    for (const sep of ['/', '?', '#']) {
      const idx = rest.indexOf(sep);
      if (idx !== -1 && idx < cut) cut = idx;
    }
    const authority = rest.slice(0, cut);
    if (!authority || authority.includes('@')) {
      return { ok: false, errorKey: 'errHostInvalid' };
    }

    let hostToken = '';
    let portToken = null;

    if (authority.startsWith('[')) {
      const m = authority.match(/^(\[[^\]]+\])(?::(.*))?$/);
      if (!m) return { ok: false, errorKey: 'errHostInvalid' };
      hostToken = m[1];
      portToken = m[2] !== undefined ? m[2] : null;
      if (portToken === '') return { ok: false, errorKey: 'errPortInvalid' };
    } else if ((authority.match(/:/g) || []).length > 1) {
      hostToken = authority;
    } else if (authority.includes(':')) {
      const idx = authority.indexOf(':');
      hostToken = authority.slice(0, idx);
      portToken = authority.slice(idx + 1);
      if (!hostToken) return { ok: false, errorKey: 'errHostInvalid' };
      if (!portToken) return { ok: false, errorKey: 'errPortInvalid' };
    } else {
      hostToken = authority;
    }

    const host = canonicalizeHost(hostToken);
    if (!host) {
      return { ok: false, errorKey: 'errHostInvalid' };
    }

    if (portToken !== null) {
      const portRes = validatePort(portToken);
      if (!portRes.ok) return { ok: false, errorKey: portRes.errorKey };
      return { ok: true, scheme, host, port: portRes.portStr, portNum: portRes.portNum };
    }

    return { ok: true, scheme, host, port: null, portNum: null };
  }

  function parseBypassList(raw) {
    let parts = [];
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i++) {
        if (typeof raw[i] === 'string') {
          parts.push(...raw[i].split(/[\s,]+/));
        }
      }
    } else if (typeof raw === 'string') {
      parts = raw.split(/[\s,]+/);
    }

    const out = [];
    const seen = new Set();
    for (let i = 0; i < parts.length; i++) {
      const norm = parts[i].trim().toLowerCase();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push(norm);
    }
    return out;
  }

  function parseBypassFile(rawText) {
    if (typeof rawText !== 'string') return [];
    const lines = rawText.replace(/^\uFEFF/, '').split(/\r?\n/);
    const tokens = [];
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';')) {
        continue;
      }
      const cleaned = trimmed
        .replace(/#.*$/, '')
        .replace(/(?:^|\s)\/\/.*$/, '')
        .trim();
      if (!cleaned) continue;

      const parts = cleaned.split(/[\s,;]+/);
      for (let j = 0; j < parts.length; j++) {
        const token = parts[j].trim();
        if (!token) continue;
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(token)) {
          const host = extractWebHostname(token);
          if (host) tokens.push(host);
        } else {
          tokens.push(token);
        }
      }
    }
    return parseBypassList(tokens);
  }

  function expandBypassListForChrome(raw) {
    const entries = parseBypassList(raw);
    const out = [];
    const seen = new Set();
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      // Leading-dot rules match only subdomains in Chromium; emit apex too so the whole domain bypasses
      if (entry.startsWith('.') && entry.length > 1 && !entry.startsWith('..')) {
        const apex = entry.slice(1);
        if (!seen.has(apex)) {
          seen.add(apex);
          out.push(apex);
        }
      }
      if (!seen.has(entry)) {
        seen.add(entry);
        out.push(entry);
      }
    }
    return out;
  }

  function validateProxyConfig(input) {
    const src = input && typeof input === 'object' ? input : {};
    const hostRes = parseProxyHostInput(src.host);
    if (!hostRes.ok) return { ok: false, errorKey: hostRes.errorKey };

    const scheme = hostRes.scheme !== null
      ? hostRes.scheme
      : (typeof src.scheme === 'string' && src.scheme.trim() ? src.scheme.trim().toLowerCase() : 'http');
    if (!isValidScheme(scheme)) {
      return { ok: false, errorKey: 'errSchemeInvalid' };
    }

    const portRes = validatePort(hostRes.port !== null ? hostRes.port : src.port);
    if (!portRes.ok) return { ok: false, errorKey: portRes.errorKey };

    return {
      ok: true,
      config: {
        scheme,
        host: hostRes.host,
        port: portRes.portStr,
        portNum: portRes.portNum,
        user: typeof src.user === 'string' ? src.user.trim() : '',
        pass: typeof src.pass === 'string' ? src.pass : '',
        bypass: parseBypassList(src.bypass).join('\n')
      }
    };
  }

  function migrateLegacyProxyAddress(proxyAddress) {
    if (typeof proxyAddress !== 'string' || !proxyAddress.trim()) return null;
    const parsed = parseProxyHostInput(proxyAddress);
    if (parsed.ok && parsed.port !== null) {
      return { host: parsed.host, port: parsed.port };
    }

    // Legacy versions stored `${host}:${port}` without brackets even for IPv6
    const trimmed = proxyAddress.trim();
    const lastColon = trimmed.lastIndexOf(':');
    if (lastColon <= 0) return null;
    const hostPart = trimmed.slice(0, lastColon);
    const portPart = trimmed.slice(lastColon + 1);
    if (!hostPart.includes(':')) return null;

    const host = canonicalizeHost(hostPart);
    const portRes = validatePort(portPart);
    if (!host || !portRes.ok) return null;
    return { host, port: portRes.portStr };
  }

  function extractWebHostname(url) {
    if (typeof url !== 'string' || !url) return '';
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.hostname || '';
      }
    } catch {
      /* ignore invalid/opaque URLs */
    }
    return '';
  }

  function registrableDomain(host) {
    if (typeof host !== 'string') return '';
    const clean = host.trim().toLowerCase().replace(/\.+$/, '');
    if (!clean) return '';
    const parts = clean.split('.').filter(Boolean);
    if (parts.length <= 2) return parts.join('.');
    const tld = parts[parts.length - 1];
    const sld = parts[parts.length - 2];
    const twoLevelSuffix = tld.length === 2 && SLD_LABELS.has(sld);
    return parts.slice(twoLevelSuffix ? -3 : -2).join('.');
  }

  function siteEntryFromHost(host) {
    if (typeof host !== 'string') return '';
    const clean = host.trim().toLowerCase().replace(/\.+$/, '');
    if (!clean) return '';
    if (isIpHost(clean) || !clean.includes('.')) return clean;
    const domain = registrableDomain(clean);
    return domain ? '.' + domain : '';
  }

  function siteEntryFromUrl(url) {
    return siteEntryFromHost(extractWebHostname(url));
  }

  return {
    VALID_SCHEMES,
    SLD_LABELS,
    isValidScheme,
    isSocksScheme,
    isIpHost,
    validatePort,
    canonicalizeHost,
    parseProxyHostInput,
    validateProxyConfig,
    migrateLegacyProxyAddress,
    parseBypassList,
    parseBypassFile,
    expandBypassListForChrome,
    extractWebHostname,
    registrableDomain,
    siteEntryFromHost,
    siteEntryFromUrl
  };
});
