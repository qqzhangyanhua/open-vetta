import type {
	DetectedExternalTerminalConfig,
	ExternalTerminalConfigKind,
	ExternalTerminalImportResult,
	TerminalAppearanceSettings,
} from "../../shared/terminal-appearance.js";
import type {
	OpenTerminalRequest,
	OpenTerminalResult,
	TerminalCapabilities,
	TerminalDaemonStatus,
	TerminalEventEnvelope,
} from "../../shared/terminal-ipc.js";
import type {
	TerminalQuickCommand,
	TerminalQuickCommandInput,
	TerminalQuickCommandsSnapshot,
} from "../../shared/terminal-quick-commands.js";

export interface DesktopTerminalApi {
	/** 本机 PTY 是否可用；为否时底部面板不提供终端入口。 */
	capabilities(): Promise<TerminalCapabilities>;
	open(request: OpenTerminalRequest): Promise<OpenTerminalResult>;
	write(terminalId: string, data: string): Promise<void>;
	resize(terminalId: string, cols: number, rows: number): Promise<void>;
	/** 前台进程名；null 表示没有或问不出来。关闭确认用。 */
	foregroundProcess(terminalId: string): Promise<string | null>;
	/** 仅断开当前视图订阅，不终止脱离式守护进程中的 PTY。 */
	detach?(terminalId: string): Promise<void>;
	close(terminalId: string): Promise<void>;
	/** 按稳定 sessionKey（如 tabId）显式终止对应 PTY。 */
	closeBySessionKey?(sessionKey: string): Promise<void>;
	/** 查询或手动停止脱离式持久终端守护进程。 */
	daemonStatus?(): Promise<TerminalDaemonStatus>;
	shutdownDaemon?(): Promise<boolean>;
	/** 按 tab 保存/读取回滚缓冲快照；tabId 跨会话稳定。 */
	saveSnapshot(tabId: string, text: string): Promise<void>;
	loadSnapshot(tabId: string): Promise<string | null>;
	/** 列出全局+当前目录快捷命令与自动探测的项目脚本。 */
	listQuickCommands?(cwd?: string): Promise<TerminalQuickCommandsSnapshot>;
	/** 新增或更新快捷命令模板。 */
	saveQuickCommand?(input: TerminalQuickCommandInput): Promise<TerminalQuickCommand>;
	/** 删除自定义快捷命令模板。 */
	deleteQuickCommand?(id: string): Promise<boolean>;
	/** 读取/保存终端外观（字体、字号、行高、闪烁与导入配色）。 */
	getAppearance?(): Promise<TerminalAppearanceSettings>;
	setAppearance?(settings: TerminalAppearanceSettings): Promise<TerminalAppearanceSettings>;
	detectExternalConfigs?(): Promise<readonly DetectedExternalTerminalConfig[]>;
	importExternalConfig?(kind: ExternalTerminalConfigKind, configPath: string): Promise<ExternalTerminalImportResult>;
	chooseAndImportExternalConfig?(kind: ExternalTerminalConfigKind): Promise<ExternalTerminalImportResult>;
	onAppearanceChanged?(listener: (settings: TerminalAppearanceSettings) => void): () => void;
	/** 所有终端的增量共用一个频道，回调里按 terminalId 分发。 */
	onEvent(listener: (envelope: TerminalEventEnvelope) => void): () => void;
}
