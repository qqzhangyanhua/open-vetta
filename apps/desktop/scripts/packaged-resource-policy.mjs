/**
 * Resources/vendor 的发布包过滤。
 *
 * macOS 内置的是解压后的 Node 目录（归档过不了公证），其中 include/ 头文件、share/ 手册与
 * CHANGELOG.md 运行时不会被读取：官方 Node 构建的 use_prefix_to_find_headers 为 false，
 * node-gyp 编译原生模块时总是按 process.release.headersUrl 下载头文件，不读安装目录里的 include/。
 * 其余平台内置的是上游原始归档，这几条规则不会命中。
 */
export function resolveVendorResourceFilters() {
	return ["**/*", "!**/*.pdb", "!node/*/include{,/**/*}", "!node/*/share{,/**/*}", "!node/*/CHANGELOG.md"];
}

/**
 * coding-agent/dist/agent-rpc-cli.mjs 只给 Windows 的 IM 子进程用（ELECTRON_RUN_AS_NODE 启动，
 * 见 src/main/im-host/coding-agent-spec.ts）；macOS/Linux 直接以 `--agent-rpc` 启动应用本体。
 */
export function shouldStageWindowsAgentRpcCli(families) {
	return families.has("win32");
}
