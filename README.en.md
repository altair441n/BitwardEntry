# BitwardEntry

[中文文档](README.md)

**BitwardEntry** is a **zero-CLI, read-only quick lookup plugin** for uTools supporting both official Bitwarden (US / EU) and self-hosted Vaultwarden instances.

## Highlights

- **No Bitwarden CLI (`bw`) Required**: Pure Node.js `crypto` + WASM (`hash-wasm`) decryption for both `PBKDF2-SHA256` and `Argon2id`, including organization-shared items (RSA-OAEP).
- **Read-Only by Design**: Focused on fast search, viewing, copying, and launching URLs—never writes to or modifies your remote vault.
- **Zero-Knowledge Sync with uTools**: Authenticates via Bitwarden Personal API Key (`client_id` + `client_secret`). Your master password (and its hash) never leaves your machine; API credentials are encrypted locally with AES-256-GCM before being saved to `utools.db` for cross-device sync.
- **Instant Local Cache**: Bitwarden's original end-to-end encrypted `/api/sync` payload is cached in the plugin's local-only data directory for instant unlock and offline lookup, followed by silent background refresh.
- **Full Item Coverage**: Logins (username, password, live TOTP / Steam Guard countdown, multiple URIs), Payment Cards (cardholder, number, expiry, CVV), Custom Fields (text, hidden, boolean with `Cmd/Ctrl + 1~9` shortcuts), Secure Notes, and Identities.
- **Fast Local Unlock & Search**: Local-only PIN unlock (auto-wipes after 5 failed attempts), Chinese Pinyin / initials search (`zsyh` → 招商银行), anonymous local recent-item boosting, optional website favicons (skipping private/local hosts), and card brand detection.
- **System Proxy Ready**: Uses browser `fetch` first to inherit macOS / Windows system proxy and uTools proxy settings, with Node HTTP/HTTPS + proxy `CONNECT` fallback.

## Development & Packaging

```bash
npm install
npm test
npm run check
npm run pack
```

`npm run pack` produces a clean, unminified, auditable directory at `dist/BitwardEntry` ready for uTools Developer Tools `.upx` packaging.

## License

[MIT](LICENSE)
