/**
 * Electron 把主进程 handler 抛出的错误包成 `Error invoking remote method '<channel>': <ErrorClass>: <原因>`，
 * preload 不剥。主进程抛的不是 Error 时没有类名这一段。
 */
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:\w*Error: )?/;

/** 只留主进程给的原因；不是这个格式的文本原样返回。 */
export function ipcErrorReason(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.replace(IPC_ERROR_PREFIX, "");
}
