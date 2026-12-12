# ModelCat

面向开发者的本地 AI 模型网关与开发工具启动台（支持 macOS / Linux）。在一个桌面应用里统一管理多厂商模型来源、实时监控账号等级与剩余额度、零污染一键启动主流 AI 编程 CLI，并可选搭配固定出口与远程访问能力。

[下载最新版](https://github.com/OpenDotAI/modelcat/releases/latest) | [全部版本](https://github.com/OpenDotAI/modelcat/releases) | [命令行指南](CLI.md) | [更新日志](CHANGELOG.md)

## 核心特性

- **模型来源管理与额度监控**：统一接入 Antigravity (Google)、Codex / OpenAI、Claude / Anthropic、Gemini API、OpenAI 兼容接口及本地 Ollama；清晰展示服务商标识、订阅等级（Ultra / Pro / Plus / Max 等）与剩余额度及重置倒计时，支持单键暂停、在线试调用与「接入客户端」一键复制配置。
- **三合一启动器与内置终端**：一键在指定项目目录启动 **Antigravity (`agy`)**、**Codex**、**Claude Code**，仅在当前会话注入本地网关环境，不修改全局配置；支持搜索模型、内置多标签 PTY 终端与外部终端启动。
- **固定出口（可选）**：按需搭配 CAT 账号，为模型来源与开发工具提供稳定一致的网络出口。
- **远程访问（可选）**：将本机模型来源一键映射到本人专属 CAT 私有入口（`my/<model>`），跨设备免 Token 费调用自己的模型。
- **请求记录与本地用量**：在「概览」与「请求记录」中实时查看本机调用明细、路由、耗时及网络与 Token 用量统计。

## 安装与首次运行

### macOS（Apple Silicon / Intel）

1. 前往 [Releases](https://github.com/OpenDotAI/modelcat/releases/latest) 下载对应架构的安装镜像：
   - Apple Silicon（M 系列）：`modelcat-aarch64-apple-darwin.dmg`
   - Intel：`modelcat-x86_64-apple-darwin.dmg`
2. 打开 DMG，将 **ModelCat.app** 拖入「应用程序」文件夹后打开。
3. 关闭主窗口会自动隐藏至后台以保持本地网关与网络服务在线；点击 Dock 图标可恢复窗口，按 `⌘Q` 彻底退出。

> **首次运行签名说明**
>
> 当前安装包在未配置 Apple Developer ID 公证时以 ad-hoc 方式签名。首次打开如遇到 macOS 安全提示，请前往 **系统设置 → 隐私与安全性** 点击「仍要打开」批准首次运行即可。安装包已保留可执行权限，无需关闭 Gatekeeper，也无需手动执行 `chmod`。

已安装版本支持在应用内 **设置 → 关于** 或终端执行 `modelcat update` 进行带数字签名校验的自动更新。

### Linux（x86_64 / ARM64）

前往 [Releases](https://github.com/OpenDotAI/modelcat/releases/latest) 下载对应架构的 `.tar.gz` 压缩包（`x86_64-unknown-linux-gnu` 或 `aarch64-unknown-linux-gnu`），解压后运行：

```sh
./modelcat start
./modelcat open
./modelcat status
./modelcat stop
```

数据目录默认位于 `~/.modelcat`（如本机已存在历史目录 `~/.channel-node` 将自动复用以保持兼容）；也可以通过 `--data-dir <目录>` 或环境变量 `MODELCAT_DATA` 指定独立目录。

## 本地接口调用示例

ModelCat 本地服务仅监听本机回环地址：

- macOS 桌面应用默认监听 `http://127.0.0.1:19701`
- Linux / 命令行版本默认监听 `http://127.0.0.1:19700`

可在界面 **模型来源 → 接入客户端** 查看推荐客户端与本地网关密钥，或在终端读取本地调用密钥（该密钥仅用于 `/v1/*`、`/v1beta/*` 与 `/r/*` 模型接口，无法访问管理接口）：

```sh
# 桌面版端口为 19701，Linux / CLI 版默认端口为 19700
BASE_URL="http://127.0.0.1:19701"
LOCAL_KEY="$(/Applications/ModelCat.app/Contents/MacOS/modelcat api-key)"

# 查看当前可用模型
curl -sS "$BASE_URL/v1/models" \
  -H "Authorization: Bearer $LOCAL_KEY"

# 发起一次本地对话调用（请替换为实际可用的模型 ID）
curl -sS "$BASE_URL/v1/chat/completions" \
  -H "Authorization: Bearer $LOCAL_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4.1",
    "messages": [{"role": "user", "content": "用一句话介绍本地模型网关的作用。"}]
  }'
```

更多命令行用法（启动器、来源管理、日志与自动更新）请参阅 [CLI.md](CLI.md)。

## 从源码构建

前置依赖：Rust 工具链（stable）与 Node.js 20+（仅在修改前端源码时需要）。

```sh
# 1. 前端类型检查与资源构建（apps/seller/web-src/*.ts -> apps/seller/web/*.js）
npm --prefix apps/seller/web-src install
npm --prefix apps/seller/web-src run check

# 2. 运行单元测试
cargo test --locked --manifest-path apps/seller/Cargo.toml

# 3. 构建命令行 / 服务端版本
cargo build --release --locked --manifest-path apps/seller/Cargo.toml

# 4. 构建 macOS 桌面应用版本（需要 macOS）
cargo build --release --locked --manifest-path apps/seller/Cargo.toml --features desktop
```

## 声明与许可

ModelCat 不隶属于 Google、OpenAI、Anthropic 或其他模型服务商。依赖许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，开源协议见 [LICENSE](LICENSE)。
