# ADR-0196: Claude / Codex 多账号隔离与工作区 Profile 路由切换

- 状态：已采纳
- 日期：2026-12-30
- 范围：`apps/desktop`（主进程 `agent-accounts`、`external-invocation`、`terminal`、`ipc`、`preload` 与设置页渲染层）

## 背景

开发者常在个人订阅与公司/客户订阅之间切换 Claude Code（`claude`）和 Codex CLI（`codex`）。此前桌面端直接继承宿主默认 `~/.claude` 与 `~/.codex`：

1. 切换账号需要手动退出重登或反复改写环境变量，无法同时保留多组登录态。
2. 不同项目目录或 OpenVetta 工作空间（Space）无法按上下文自动选用对应的 Claude / Codex 账号与自定义环境配置。
3. 使用隔离账号运行外部 Agent 后，若会话扫描仍只查默认 `~/.claude/projects` / `~/.codex/sessions`，会导致无法定位会话 ID 与 `--resume` 续聊。

## 决策

1. **受管隔离目录与归属标记**：
   - 元数据持久化于 `~/.vetta/agent-accounts.v1.json`（`schemaVersion: 1`，原子写 + 串行写队列 + 损坏备份）。
   - 托管账号目录存放于 `~/.vetta/agent-accounts/{claude,codex}/<accountId>/home`（目录 `0o700`、凭据文件 `0o600`），容器目录写入 `profile.json` 归属标记；删除与写入前均做路径越界与归属核验，绝不修改用户原生 `~/.claude` / `~/.codex`。
   - **Claude Code**：通过 `CLAUDE_CONFIG_DIR` 隔离 `.claude.json` / `.credentials.json` 及运行态；初始化时软链 `skills` / `commands` / `agents` / `plugins` / `hooks`，为 `CLAUDE.md` 生成 `@~/.claude/CLAUDE.md` 导入，并对镜像的 `settings.json` 剥离 `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` 等凭据键。登录调用 `claude auth login --claudeai`。
   - **Codex CLI**：通过 `CODEX_HOME` 隔离 `auth.json` 与 `sessions/`；初始化时镜像 `~/.codex/config.toml` 并强制 `cli_auth_credentials_store = "file"`，登录命令附加 `-c cli_auth_credentials_store=file`，防止 macOS/Windows 系统钥匙串串联覆盖其他账号。读取 `auth.json` 内 JWT `id_token` 提取邮箱、套餐与工作区标签。

2. **免重启工作区 Profile 与多级路由**：
   - 引入 `WorkspaceProfile`（绑定可选的 Claude 账号、Codex 账号与非敏感自定义环境变量覆盖），支持无重启切换全局激活 Profile。
   - 按固定优先级解析任意工作目录 `cwd` 的有效账号与环境补丁：
     1. 工作区/项目路径绑定（最长路径前缀匹配，自动覆盖子目录与同根 worktree）
     2. 所属 OpenVetta 工作空间（Space）绑定
     3. 当前全局激活的 `WorkspaceProfile`
     4. Profile 未指定某家账号时回退至该家全局激活账号，再回退到系统默认（`system`）

3. **全链路环境注入与会话定位**：
   - 外部 Agent 调用（`external-invocation`）启动 `claude-code` / `codex` 时按 `cwd` 解析环境补丁并剥离冲突的继承密钥（如托管 Claude 剥离 `CLAUDE_CODE_OAUTH_TOKEN`，托管 Codex OAuth 剥离 `OPENAI_API_KEY`），并把本次启动锁定的会话根目录用于退出后定位会话 ID 与 `--resume`。
   - 内置终端（脱离式守护进程与进程内回退）打开时同步注入当前工作区的 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`、`VETTA_WORKSPACE_PROFILE` 及自定义覆盖变量。

## 备选方案

- **整应用重启动切 Profile（独立 `userData` 目录）**：需要重启 Electron 进程并中断当前窗口与对话，且与 OpenVetta 既有的多工作空间（Space）体验割裂；采用进程内免重启 Profile + 隔离 CLI 目录更贴合现有架构。
- **直接覆写 `~/.claude.json` 或 `~/.codex/auth.json`**：并发终端与外部 CLI 会互相踩写登录态，且存在刷新令牌丢失风险，因此坚持按账号隔离目录，仅只读探测系统默认态。

## 后果

- 新增设置页「账号与 Profile」入口及 `window.vetta.agentAccounts` IPC 合同，支持交互式登录（含取消与链接/设备码展示）、从系统默认快照导入、重命名、移除、Profile 切换及项目/Space 路由绑定。
- 托管账号目录与系统默认目录完全隔离；用户将某项切回「系统默认」即可立即恢复原生行为，无迁移成本。
