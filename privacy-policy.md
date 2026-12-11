# Privacy Policy — Proxy Toggle

**Last updated:** 2026-12-10

## Overview

Proxy Toggle is a browser extension that configures and toggles browser proxy settings. It does **not** collect, track, or share any personal data.

## Data Storage

All settings (proxy host, port, protocol, optional username and password, and bypass list) are stored **locally** on your device using the browser's `chrome.storage.local` API. This data is never sent to the developer or any external analytics/third-party service; stored credentials are only sent directly to the proxy server you configure when it requests authentication (HTTP 407).

## Data Collection

This extension does **not** collect, track, or transmit:

- Personal information
- Browsing history
- Analytics or usage data
- Cookies or identifiers

## Permissions

| Permission | Purpose |
|---|---|
| `proxy` | Set and clear browser proxy configuration |
| `storage` | Persist proxy settings and bypass list locally across browser restarts |
| `activeTab` | Read the active tab's domain only when you add or remove the current site from the bypass list via long-press or keyboard shortcut; no page content or browsing history is stored or transmitted |
| `webRequest` | Intercept proxy authentication challenges (HTTP 407) |
| `webRequestAuthProvider` | Provide stored credentials directly to your configured proxy server |
| `<all_urls>` | Required by `webRequest.onAuthRequired` to match all URLs; no page content is read or modified |

## Third Parties

This extension does not communicate with any third-party analytics or external services (only the proxy server you explicitly configure, when authenticating).

## Changes

If this policy is updated, the changes will be reflected on this page with an updated date.

## Contact

If you have questions about this policy, please open an issue on the [GitHub repository](https://github.com/aziphale/proxy-toggle).
