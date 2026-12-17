<p align="center">
  <img src="./src/logo.png" alt="BitwardEntry" width="96" height="96" />
</p>

<h1 align="center">BitwardEntry</h1>

<p align="center">
  <sub>/ˌbɪt.wɔːrˈdɛn.tri/ · Bitwarden + Entry</sub>
</p>

<p align="center">
  <a href="./README.md">简体中文</a> | English
</p>

A zero-CLI, read-only quick lookup [uTools](https://www.u-tools.cn/) plugin for Bitwarden and Vaultwarden. Decrypt your vault locally using Bitwarden's encryption protocol and Personal API Key, with encrypted configuration synced across devices via uTools.

## Features

- **Zero CLI & Read-Only**: Pure local Node.js + WASM decryption (`PBKDF2-SHA256` and `Argon2id`) supporting Bitwarden US (`.com`), EU (`.eu`), self-hosted Vaultwarden, and organization-shared items—strictly read-only without modifying remote data.
- **Master Password Stays Local**: Authenticates with Personal API Key (`client_id` + `client_secret`), compatible with any 2FA setup. Your master password never leaves your device; encrypted API credentials and preferences sync via `utools.db`, while the encrypted vault cache stays in the local plugin data directory for instant unlock and offline lookup.
- **Full Item Coverage**:
  - **Logins**: Username, masked/revealable password with character colorization, live TOTP / Steam Guard countdown, one-click fill (`username → Tab → password`), and one-click URL open or copy.
  - **Payment Cards**: Visual card preview, cardholder name, card number (whitespace stripped on copy, direct typing supported), expiration date, and CVV (direct typing supported).
  - **Custom Fields, Secure Notes, Identities & SSH Keys**: Text, hidden (with direct typing and character colorization), and boolean fields with `Cmd/Ctrl + 1~9` quick-copy shortcuts; read-only viewing and copying for Bitwarden SSH keys (fingerprint, public key, and masked private key).
- **Keyboard-First Workflow & Fast Search**:
  - 9 customizable shortcuts synced with uTools: `Enter` copy primary field, `Cmd/Ctrl + U` copy username, `Cmd/Ctrl + T` copy TOTP/CVV, `Cmd/Ctrl + E` toggle reveal, `Cmd/Ctrl + G` / `Cmd/Ctrl + Shift + G` open or copy URL, `Cmd/Ctrl + Shift + L` fill username and password, `Cmd/Ctrl + Shift + V` type primary field directly, `Cmd/Ctrl + R` sync now, and `Cmd/Ctrl + L` lock immediately.
  - Supports Chinese Pinyin / initials search, folder filtering (including No Folder), optional local recent-item boosting, optional website favicons (skipping private/local hosts), and local-only PIN unlock (auto-wipes after 5 failed attempts).
- **Security & Proxy Support**: Auto-clears clipboard after copying sensitive fields (default 30s), auto-locks on timeout or window hide, and inherits macOS / Windows system proxy and uTools proxy settings.

## Quick Triggers

| Trigger / Input | Feature | Behavior |
| --- | --- | --- |
| `BitwardEntry` / `Bitwarden 密码库` | Open vault | Opens plugin window with all items |
| `Bitwarden 登录` | Filter logins | Opens window filtered to Login items |
| `Bitwarden 支付卡` | Filter payment cards | Opens window filtered to Card items |
| Select text (1–60 chars, single line) → `Bitwarden 快查` | Quick lookup | Opens window and searches the selected text |

## Installation & Requirements

Search for `BitwardEntry` in the uTools Plugin Store to install.

Runtime requirements:

- [uTools](https://www.u-tools.cn/) (8.0+ recommended)
- A Bitwarden or self-hosted Vaultwarden account with a Personal API Key (**Settings → Security → Keys → View API Key** in the web vault)

## Development & Packaging

Node.js 18+ is required for local development and running unit tests.

### 1. Install Dependencies & Run Tests

```bash
git clone https://github.com/altair441n/BitwardEntry.git
cd BitwardEntry
npm ci
npm test
npm run check
```

### 2. Debug in uTools

1. Open **uTools Developer Tools** inside uTools.
2. Create or import a project and point it to `plugin.json` in the repository root.
3. Start development mode to test the plugin.

### 3. Package for Release

uTools requires a clean directory containing only runtime files and production dependencies (without `.git/` or test files):

```bash
# Outputs to ./dist/BitwardEntry by default, or pass a custom directory
npm run pack
# Example: bash scripts/pack.sh ~/Downloads/BitwardEntry
```

Select the generated directory in uTools Developer Tools to package and submit.

## Credits

- [hash-wasm](https://github.com/Daninet/hash-wasm)
- [pinyin-match](https://github.com/xmflswood/pinyin-match)

## License

Licensed under the [MIT License](./LICENSE).
