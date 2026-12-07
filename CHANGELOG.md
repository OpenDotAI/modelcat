# ModelCat updates

## 个人桌面版升级（2026-12）

- **纯个人自用桌面端瘦身**：聚焦「本地连接 + CAT 海外防封出口代理 + CAT 私有通道跨端自用 + 开发者启动器 + 买家钱包」，彻底移除桌面端公开接单与卖家面板并从后端强制锁死 `personal_only` 安全边界。
- **三工具一键启动器**：支持 **Antigravity（AGY）**、**Codex CLI** 与 **Claude Code** 一键注入本地代理、模型与防误扣环境变量启动。
- **多通道连接与官方 API Key 选择器**：支持 Codex / AGY OAuth、OpenAI / Anthropic / Google Gemini 官方 API Key、CAT 平台算力连接与本地 Ollama。
- **CAT 私有通道与解绑闭环**：支持私有节点一键绑定与二次确认安全解绑、单连接私有桥接开关、模型 ID 点击即复制。
- **macOS 桌面体验优化**：点击窗口关闭按钮或 `Cmd+W` 自动隐藏到后台保持代理与私有通道在线，点击 Dock 图标恢复窗口，`Cmd+Q` 干净退出。

## 历史修复

- 修复 DSH 自定义模型默认发送 128000 预算而被网关拒绝的问题；按具体型号及网关有效能力生成参数。
- 明确区分官方能力、平台限制与旧节点兼容上限，支持逐模型上下文、输入类型和 reasoning。
- DSH App 改为缓存启动、独立端口、就绪后打开及重复点击复用；启动失败有可见反馈。

## 0.2.0

- 客户端命名为 modelcat，保留旧 profile 与命令入口兼容。
- macOS App + DMG 安装，归档保留执行权限；签名与公证可接入发布流程。
- MSP 节点绑定、模型发现、多选报价、Kiro Session 导入与收款/收益工作台。
- Claude 风格本地管理界面。
- 为 Codex、Claude Desktop、DSH 创建独立网关配置与 App 入口，重复执行时刷新可用模型。
- 节点自动识别并上报公网 IP，保留网关实际观察到的连接地址与来源。
- 安装包内保留 ModelCat 与 Asale 的许可证和第三方声明。
- Release 包含源码版本、平台信息与 SHA-256 校验和。

发布说明会明确签名状态。无 Developer ID 的包依然受 Gatekeeper 首次运行检查。
