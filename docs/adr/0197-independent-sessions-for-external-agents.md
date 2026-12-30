# ADR-0197: 外部 Agent 切换与新增拆分为独立会话，侧栏全量展示 Agent 图标

- 状态：已采纳
- 日期：2026-12-30
- 范围：`apps/desktop`（渲染层 `conversation`、`bottom-panel`、`project`、`shared`）与 `packages/theme-ui`
- 关联：补充并调整 [ADR-0128](0128-external-agent-invocations.md)

## 背景

ADR-0128 将外部智能体（如 `agy`、`codex`、`claude-code`、`grok` 等）的交互式终端托管在当前 Vetta 会话的底部面板中。当用户在已有会话里通过顶栏「发给」切换另一个外部 Agent，或通过底部面板「+」/ 空态选择器新增外部 Agent 时，新启动的外部终端会被追加为当前会话底部面板里的第二个标签页。这带来两个明显体验问题：

1. **右侧多标签与左侧单会话失配**：用户先后与 `agy` 和 `codex` 对话时，右侧出现了两个独立的 Agent 标签，但左侧边栏仍只展示一条原会话记录，无法直接辨识与切换两个独立对话。
2. **侧栏缺乏 Agent 身份线索**：侧栏会话行未展示归属 Agent 图标；即便未来补上，外部交互式 CLI 在运行期间始终处于 `running` 状态，若状态图标继续占据行首唯一图标位，会直接遮挡 Agent 图标。

## 决策

1. **从入口拆分外部 Agent 会话**：
   - 底部面板「+」菜单与空态选择器（`useExternalAgentMenuItems`）点选外部 Agent 时，不再向当前会话追加外部调用标签，而是归一回所属项目或默认「对话」桶，创建一条全新独立的 Vetta 会话并全屏打开该外部终端。
   - 全屏外部终端顶栏「发给」切换器（`ChatView`）切到另一个外部 Agent 时，若当前会话没有历史遗留的同名标签，直接新建独立 Vetta 会话并启动目标交互式 Agent（`one-shot` 形态或从纯外部会话切回内置 `penguin` 时跳转至对应桶的新会话页），保持原会话的标签与接收方不变。
   - 已有会话输入栏（`DefaultInputBarConnector` / `SessionExternalInvocationPage`）发起外部调用时，通过纯策略 `shouldForkExternalAgentSession` 判定：只要当前会话已有内置对话消息、已归属或存在其他外部 Agent 标签、或用户显式要求开新会话，均新建独立 Vetta 会话；仅当会话为空或续接同一外部 Agent（如「已完成」里的恢复）时留在原会话。
   - `useSessionOpener` 在从已有会话内部直接新建独立会话（来源草稿键不是 `new:` / `new-space:`）时改走 `adoptExistingSessionInputDraft`，不再迁移或夺走原会话的输入草稿、接收方与底部面板布局。
   - 历史已存在的多标签会话保持向后兼容，可继续在原会话内切换既有标签。

2. **侧栏全量展示 Agent 图标且不被状态遮挡**：
   - 将全部 Agent 品牌图标（内置 `penguin` 与 `omp`、`droid`、`grok`、`cursor-agent`、`claude-code`、`agy`、`codex`、`pi`、`opencode`）统一收敛至 `@vetta-org/theme-ui/shared` 的 `AgentBrandIcon`，`ExternalAgentMark` 降为薄包装，避免双份维护。
   - `DefaultSessionRowView` 与 `SessionRowView` 接收纯数据属性 `agentId`，将 Agent 图标常驻行首；运行中、等待处理、排期、标签色点、置顶、分叉与 worktree 分支等状态/元信息改为在标题右侧紧凑展示，确保任何状态下都不遮挡 Agent 图标。
   - 渲染层引入按 store 去重的 `sessionExternalAgentsAtom`（含启动瞬间乐观写入与运行态变化自动对账），供「对话」、项目分组、「已完成」折叠、「已归档」与会话总览共用，避免侧栏多分组重复发起 `sessionAgents` IPC。

## 备选方案

- **保留单会话多标签，仅在侧栏按标签展开多行或父子缩进**：需要为同一底层会话制造虚拟子行，标题、重命名、置顶、归档、删除等操作在「整条会话」与「单个标签」间语义割裂。
- **仅外部 Agent 显示图标、内置 Vetta 会话留空**：侧栏相邻会话行首出现有图标与无图标混排，扫描对齐感差；全量显示（内置用 Vetta 图标）视觉更统一。

## 后果

- 每次切换或新增不同外部 Agent 都会在侧栏产生独立的会话条目，拥有独立工作目录、标题、归档/删除生命周期与 Agent 图标，点击即可直达对应全屏终端。
- 普通内置 shell 终端与插件底部面板仍留在当前会话的底部面板中，分屏与多标签能力不受影响。
- 既有持久化的多标签外部调用会话无需数据迁移，仍可正常打开与关闭。
