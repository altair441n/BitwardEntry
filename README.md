# BitwardEntry

[English](README.en.md)

**BitwardEntry** 是一款面向 uTools 的 **Bitwarden / Vaultwarden 免 CLI 只读快查插件**。无需在电脑上安装和配置 Bitwarden CLI（`bw`），直接通过官方加密协议与 Personal API Key 本地解密你的密码库，配合 uTools 会员云同步加密配置，换设备输入一次主密码即可秒搜、秒复制。

## 为什么做这个插件

- **零 CLI 依赖**：纯本地 Node.js + WASM 加解密，跨 Windows / macOS / Linux 免配置外部命令行工具，冷启动与搜索响应毫秒级。
- **只读不改库**：专注于高频的查看、复制与打开网址场景，不提供云端增删改写入，避免误改或破坏线上密码库数据。
- **主密码永不上传网络**：采用官方 Personal API Key（`client_id` + `client_secret`）鉴权，天然兼容任意 2FA 方式与官方节点风控；主密码（含哈希）全程仅留在本机，用于 AES-256-GCM 封装同步配置和本地解密密码库。
- **支持 uTools 会员云同步**：服务器节点、邮箱、经主密码加密后的 API Key 与插件偏好存入 `utools.db`；原始加密密文缓存仅落盘在插件本机数据目录（不参与云同步），实现本地秒开与离线查询。

## 核心功能

- **多节点与组织兼容**：支持 Bitwarden 美国节点（`.com`）、欧盟节点（`.eu`）、自建 Vaultwarden / Bitwarden；支持 `PBKDF2-SHA256` 与 `Argon2id` KDF；支持个人条目与组织（Organization）共享条目。
- **全条目类型查看与一键复制**：
  - **登录项**：用户名、密码（默认掩码可切换明文）、**实时 TOTP / Steam 倒计时**、多网址一键打开或复制。
  - **支付卡**：可视化卡片预览、持卡人、卡号（复制自动去空格）、有效期、安全码 CVV。
  - **自定义字段**：完整支持文本、隐藏字段与布尔字段，并分配 `Cmd/Ctrl + 1~9` 快捷键一键复制。
  - **安全笔记与身份信息**：结构化展示与一键复制。
- **全键盘流操作**（8 项高频快捷键均可在「设置 → 快捷键」中自定义并随 uTools 同步）：
  - `↑` / `↓`：切换条目；`Tab` / `Shift+Tab`：切换分类；`Cmd/Ctrl + F`：聚焦顶部搜索框
  - `Enter`：复制主字段（登录复制密码 / 支付卡复制卡号 / 笔记复制正文）
  - `Cmd/Ctrl + U`：复制用户名 / 持卡人（可自定义）
  - `Cmd/Ctrl + T`：复制 TOTP / 支付卡 CVV（可自定义）
  - `Cmd/Ctrl + E`：显示 / 隐藏当前条目密文（可自定义）
  - `Cmd/Ctrl + G` / `Cmd/Ctrl + Shift + G`：打开主网址（支付卡复制有效期） / 复制主网址（可自定义，打开时严格校验仅放行 `http/https`）
  - `Cmd/Ctrl + Shift + V`：直接输入主项（可自定义，不经过剪贴板）
  - `Cmd/Ctrl + 1~9`：复制第 1~9 个自定义字段
  - `Cmd/Ctrl + R`：手动强制同步（可自定义）
  - `Cmd/Ctrl + L`：立即锁定（可自定义）
- **快捷解锁与高效检索**：
  - **本机 PIN 码解锁**：仅保存在当前设备（不上传云同步），连续输错 5 次自动清除并退回主密码。
  - **中文拼音 / 首字母搜索**：英文输入法下直接敲 `zsyh` / `zhaoshang` 即可秒搜中文条目、文件夹与自定义字段。
  - **最近常用置顶 & 网站 Favicon**：本机匿名记录常用条目 ID 自动排前；可选显示网站 Favicon（自动跳过内网域名）。
- **安全细节**：敏感字段复制后默认 30 秒自动清空剪贴板；支持自定义超时自动锁定或离窗即锁；网络请求自动继承 macOS / Windows 系统代理与 uTools 代理。

## 快速开始

### 1. 获取 Personal API Key

1. 登录你的 Bitwarden / Vaultwarden 网页端。
2. 进入 **设置 (Settings) → 安全 (Security) → 密钥 (Keys)**。
3. 点击 **查看 API 密钥 (View API Key)**，输入主密码后复制 `client_id` 和 `client_secret`。

### 2. 开发与打包

```bash
npm install
npm test
npm run check
npm run pack
```

执行 `npm run pack` 会在 `dist/BitwardEntry` 生成可直接导入 **uTools 开发者工具** 打包 `.upx` 的干净目录（仅包含生产依赖 `hash-wasm` 与 `pinyin-match`，全部源码明文可读、无混淆）。

## 安全架构说明

- `src/preload.js` 严格遵循最小权限边界：不操作 DOM，通过 `Object.freeze` 暴露受控方法；所有对称密钥、组织密钥与 API 凭据均隔离在 Node 闭包内，锁定或退出时立即清零。
- 仅向用户配置的 Bitwarden / Vaultwarden 节点发起请求，无任何第三方中转或统计埋点。

## License

[MIT](LICENSE)
