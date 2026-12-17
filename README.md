<p align="center">
  <img src="./src/logo.png" alt="BitwardEntry" width="96" height="96" />
</p>

<h1 align="center">BitwardEntry</h1>

<p align="center">
  <sub>/ˌbɪt.wɔːrˈdɛn.tri/ · Bitwarden + Entry</sub>
</p>

<p align="center">
  简体中文 | <a href="./README.en.md">English</a>
</p>

免 CLI 的 Bitwarden / Vaultwarden 只读快查 [uTools](https://www.u-tools.cn/) 插件，无需安装命令行工具，通过官方加密协议与 Personal API Key 在本机解密密码库，配合 uTools 云同步加密配置实现跨设备秒搜与一键复制。

## 功能概览

- **免 CLI 与只读安全**：纯本地 Node.js 与 WASM 加解密，支持 `PBKDF2-SHA256` 与 `Argon2id`，兼容官方节点（`.com` / `.eu`）、自建 Vaultwarden 与组织（Organization）共享条目；专注查看与复制，不向云端写入或修改数据。
- **主密码永不上传**：采用 Personal API Key 鉴权，天然兼容各类 2FA；主密码仅留在本机用于本地解密与封装同步配置。服务器节点、邮箱、加密后的 API Key 与插件偏好随 `utools.db` 跨设备同步，原始密文缓存仅存于插件本机目录，支持秒开与离线查询。
- **全条目类型查看与复制**：
  - **登录项**：用户名、密码（默认掩码，展开支持字符着色区分）、实时 TOTP / Steam 验证码倒计时、一键「填充」（依次输入用户名 → Tab → 密码）、多网址一键打开或复制。
  - **支付卡**：卡片视觉预览、持卡人、卡号（复制自动去空格、支持直接输入）、有效期、安全码 CVV（支持直接输入）。
  - **自定义字段、安全笔记、身份信息与 SSH 密钥**：支持文本、隐藏字段（支持直接输入与字符着色）与布尔字段，并分配 `Cmd/Ctrl + 1~9` 快捷键一键复制；支持只读查看与复制 SSH 密钥（指纹、公钥与掩码私钥）。
- **全键盘流操作与快捷检索**：
  - 9 项高频快捷键均可在「设置 → 快捷键」自定义并随 uTools 同步：`Enter` 复制主项、`Cmd/Ctrl + U` 复制用户名、`Cmd/Ctrl + T` 复制验证码/CVV、`Cmd/Ctrl + E` 显隐密文、`Cmd/Ctrl + G` / `Cmd/Ctrl + Shift + G` 打开或复制主网址、`Cmd/Ctrl + Shift + L` 一键填充账密、`Cmd/Ctrl + Shift + V` 直接输入主项、`Cmd/Ctrl + R` 手动同步、`Cmd/Ctrl + L` 立即锁定。
  - 支持中文拼音与首字母搜索、按文件夹（含「无文件夹」）筛选、可选常用条目本机置顶、可选网站 Favicon 显示（自动跳过内网域名）以及本机 PIN 码快捷解锁（连续输错 5 次自动清除）。
- **安全与网络细节**：敏感字段复制后默认 30 秒自动清空剪贴板，支持超时自动锁定或离窗即锁；自动继承 macOS / Windows 系统代理与 uTools 代理。

## 快捷触发方式

| 触发词 / 选中内容 | 对应功能 | 执行方式 |
| --- | --- | --- |
| `BitwardEntry` / `Bitwarden 密码库` | 打开密码库全部条目 | 打开窗口 |
| `Bitwarden 登录` | 直接筛选登录项 | 打开窗口并切到登录分类 |
| `Bitwarden 支付卡` | 直接筛选支付卡 | 打开窗口并切到支付卡分类 |
| 选中文字（1–60 字符，不含换行）→ `Bitwarden 快查` | 按选中文本检索条目 | 打开窗口并填入搜索词 |

## 安装与环境要求

在 uTools 插件应用市场搜索 `BitwardEntry` 安装即可使用。

运行依赖：

- [uTools](https://www.u-tools.cn/)（推荐 8.0 及以上）
- Bitwarden 或自建 Vaultwarden 账号及其 Personal API Key（网页端进入 **设置 → 安全 → 密钥 → 查看 API 密钥** 获取 `client_id` 与 `client_secret`）

## 本地开发与打包

本地开发与运行单元测试需要 Node.js 18+。

### 1. 安装依赖并运行测试

```bash
git clone https://github.com/altair441n/BitwardEntry.git
cd BitwardEntry
npm ci
npm test
npm run check
```

### 2. 在 uTools 中调试

1. 在 uTools 中打开 **uTools 开发者工具**。
2. 新建或导入项目，选择仓库根目录下的 `plugin.json`。
3. 点击「接入开发」即可启动调试。

### 3. 生成打包目录

uTools 发布目录仅包含插件运行时文件与生产依赖（排除 `.git/` 与测试文件），执行以下命令生成干净的打包目录：

```bash
# 默认输出到 ./dist/BitwardEntry，也可通过参数指定目标路径
npm run pack
# 示例：bash scripts/pack.sh ~/Downloads/BitwardEntry
```

在 uTools 开发者工具中选择生成的目录即可打包发布。

## 鸣谢

- [hash-wasm](https://github.com/Daninet/hash-wasm)
- [pinyin-match](https://github.com/xmflswood/pinyin-match)

## License

本项目基于 [MIT License](./LICENSE) 开源。
