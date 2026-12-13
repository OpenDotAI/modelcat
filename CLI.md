# ModelCat 命令行指南

ModelCat 桌面应用与 Linux 发行版均内置同一套 `modelcat` 命令行工具，可用于启停本地服务、管理模型来源、发起本地试调用、启动编程 CLI 以及检查和安装签名更新。

## 快速上手

### macOS

CLI 随 `ModelCat.app` 一起分发，可在当前终端会话中定义一个快捷函数：

```sh
modelcat() { "/Applications/ModelCat.app/Contents/MacOS/modelcat" "$@"; }
modelcat --version
modelcat status
```

### Linux

解压对应平台的 `.tar.gz` 后直接运行 `./modelcat`（或将其放入 `PATH` 目录）：

```sh
./modelcat start
./modelcat status
./modelcat open
```

## 全局参数、端口与数据目录

所有子命令均支持以下全局参数：

- `--bind <ADDR:PORT>`：指定本地监听地址（仅允许回环地址，如 `127.0.0.1`）。
  - macOS 桌面构建默认值为 `127.0.0.1:19701`
  - Linux / 命令行构建默认值为 `127.0.0.1:19700`
- `--data-dir <PATH>`：指定独立的数据目录。

数据目录与凭据约定：

- 默认目录为 `~/.modelcat`（若本机已存在历史目录 `~/.channel-node`，将自动复用以兼容既有配置）。
- 也可通过环境变量 `MODELCAT_DATA` 指定目录（兼容旧变量 `CHANNEL_NODE_DATA`）。
- `local-api.token`：本地模型网关调用密钥，仅能调用 `/v1/*`、`/v1beta/*` 和 `/r/*` 推理接口。
- `control.token`：本地管理密钥，用于 WebUI 和 `/api/*` 管理接口。

## 服务管理与 WebUI

```sh
modelcat launch                    # macOS 启动桌面应用；Linux 按需启动服务并打开 WebUI
modelcat start                     # 后台启动本地服务
modelcat stop                      # 优雅停止本地服务
modelcat restart                   # 重启本地服务
modelcat serve                     # 前台运行本地服务
modelcat status                    # 查看当前运行状态（JSON）
modelcat logs --lines 200          # 查看最近 N 行节点日志（默认 100）
modelcat open                      # 在系统默认浏览器中打开本地 WebUI
modelcat url                       # 打印带管理令牌的本地 WebUI 链接
modelcat api-key                   # 打印本地模型调用密钥（local-api.token）
modelcat pause                     # 暂停外部转发并等待进行中请求完成
modelcat resume                    # 恢复服务状态
modelcat autostart enable          # 开启开机自启（macOS LaunchAgent / Linux systemd user）
modelcat autostart disable         # 关闭开机自启
```

## 模型来源与本地 Ollama

### 管理模型来源（`connections`）

```sh
modelcat connections list
modelcat connections save source.json --check-only
modelcat connections save source.json
modelcat connections save source.json --id <SOURCE_ID>
modelcat connections authorize "我的 Codex"
modelcat connections authorize "我的 Codex" --id <SOURCE_ID>
modelcat connections check <SOURCE_ID>
modelcat connections test <SOURCE_ID>
modelcat connections test <SOURCE_ID> --model <MODEL_ID> --skip-inference
modelcat connections rename <SOURCE_ID> "新名称"
modelcat connections refresh <SOURCE_ID>
modelcat connections remove <SOURCE_ID>
```

说明：

- `connections save <FILE|->` 读取 JSON 配置（传 `-` 可从标准输入读取），包含 `label`、`base`、`protocol` 与可选 `key`。`protocol` 支持 `messages`、`chat_completions`、`responses`、`ollama`；添加 `--check-only` 仅执行连通性与模型发现，不写入配置。
- `connections authorize <LABEL>` 通过设备码流程完成 Codex 订阅账号授权（按终端提示在浏览器输入设备码），加 `--id <ID>` 可为已有来源续期。
- `connections test <ID>` 直连指定来源执行连通性与延迟诊断，支持 `--model`、`--no-ip` 与 `--skip-inference`。

### 发现与登记本地 Ollama 模型（`upstream`）

```sh
modelcat upstream discover http://127.0.0.1:11434
modelcat upstream register http://127.0.0.1:11434 qwen2.5:7b
```

## 本地试调用、启动器与请求记录

```sh
# 使用本地已配置模型发起试调用
modelcat trial <MODEL_ID> "用一句话解释什么是哈希" --stream

# 单次轻量探测调用
modelcat probe <MODEL_ID>

# 在指定项目目录启动 Antigravity CLI（agy），仅当前会话生效，不修改全局配置
modelcat launch-agy --dir /path/to/project
modelcat launch-agy --dir /path/to/project --model <MODEL_ID> --terminal iterm2
modelcat launch-agy --dir /path/to/project --print-only

# 查看请求记录列表或单条请求详情
modelcat requests
modelcat requests --status failed
modelcat requests --source <SOURCE_ID> --since 1735689600 --before 1735776000
modelcat requests <REQUEST_ID>
```

## 托管终端与实时接入（`term`）

`modelcat term`（简写 `modelcat t`）直接连接本机运行中的 ModelCat 终端会话，并与桌面端实时双向同步：在 CLI 启动的会话会自动出现在桌面端标签栏，按 `Ctrl+]` 可随时脱离而不中断后台进程。

```sh
# 列出当前托管终端会话（别名 list / ps，支持按语义状态筛选、--wide 预览与 --json）
modelcat term ls
modelcat term ls --state blocked
modelcat term ls --wide
modelcat term ls --json

# 启动新会话并立即交互接入（默认 shell，可选 agy / antigravity / codex / claude）
modelcat term run
modelcat term run agy --dir /path/to/project --model <MODEL_ID>
modelcat term run codex --proxy
modelcat term run shell --no-proxy --detach   # 仅后台创建，桌面端立即可见

# 接入已有会话（别名 a；省略参数时自动接入唯一或最近活跃的运行中会话）
modelcat term attach
modelcat term attach <ID_PREFIX_OR_KEYWORD>

# 向指定会话直接发送文本或确认指令（默认附加回车立即执行，--no-enter 发送原始字符）
modelcat term send <ID_PREFIX_OR_KEYWORD> "cargo test"
modelcat term send <ID_PREFIX_OR_KEYWORD> y
modelcat term send <ID_PREFIX_OR_KEYWORD> "partial input" --no-enter

# 等待会话到达目标语义状态或出现指定输出内容（默认 --until settled，支持 --json）
modelcat term wait <ID_PREFIX_OR_KEYWORD>
modelcat term wait <ID_PREFIX_OR_KEYWORD> --until blocked --timeout 60
modelcat term wait <ID_PREFIX_OR_KEYWORD> --until done --pattern "test result: ok" --json

# 查看会话缓存输出（支持 --lines / -n 指定尾部行数）
modelcat term logs <ID_PREFIX_OR_KEYWORD>
modelcat term logs <ID_PREFIX_OR_KEYWORD> --lines 100

# 终止并移除终端会话（别名 rm）
modelcat term kill <ID_PREFIX_OR_KEYWORD>
```

说明：

- 会话列表自动识别五种语义状态：`待确认!`（`blocked`，等待交互确认或密码输入）、`运行中`（`working`，持续输出中）、`已完成*`（`done`，输出已结束且尚未查看确认）、`空闲`（`idle`，就绪等待输入）与 `已退出(code)`（`exited`）。
- `term wait` 默认 `--until settled` 会在会话进入 `done`、`blocked` 或 `exited` 任一稳定状态时立即返回（退出码 `0`），适合脚本或编排智能体在后台驱动多个 CLI 会话；超时（默认 `300` 秒）返回非零退出码。
- 接入后默认进入原始终端模式，完整保留真彩色与快捷键，终端窗口尺寸变更会自动同步至远端 PTY；按 `Ctrl+]` 可安全脱离并返回当前 Shell。
- 未指定 `--proxy` 或 `--no-proxy` 时，自动检测本机固定出口状态：`shell` 会话在出口不可用时自动回退直连；`agy`、`codex`、`claude` 在出口就绪时自动启用固定出口。

## 网络与固定出口诊断

```sh
# 检测 Claude API 或 Claude OAuth 连通性（不发送凭据）
modelcat network check claude
modelcat network check claude-oauth

# 检查 CAT 固定出口配置、连通性与本机虚拟网卡路由冲突
modelcat egress profile
modelcat egress check
modelcat egress check --region us
modelcat egress tun-check
```

`egress profile` 与 `egress check` 默认自动读取本机已保存的 CAT 凭据，也支持通过 `--gateway`、`--key`（或环境变量 `MODELCAT_CAT_GATEWAY`、`MODELCAT_CAT_KEY`）、`--region`、`--seat-id` 按需覆盖；`egress check` 还支持 `--canary-url` 指定探测地址。

## 本地管理接口调用

`modelcat api` 使用本机 `control.token` 调用 `/api/*` 管理接口：不带 `--body` 时发送 `GET`，带 `--body <FILE>` 或 `--body -` 时发送 `POST` JSON，并直接输出响应内容。

```sh
modelcat api /api/status
modelcat api '/api/request-history?status=failed'
modelcat api /api/traffic/5m
modelcat api /api/token-usage/24h
```

## 检查与安装更新

ModelCat 发布包均附带 Ed25519 数字签名与 SHA-256 校验和，支持在命令行直接检查和原地升级：

```sh
modelcat update --check   # 仅检查是否有新版本
modelcat update           # 交互式确认并下载、校验、安装更新
modelcat update --yes     # 非交互环境下直接安装更新
```

查看完整参数与最新子命令说明，可随时运行 `modelcat --help` 或 `modelcat <子命令> --help`。
