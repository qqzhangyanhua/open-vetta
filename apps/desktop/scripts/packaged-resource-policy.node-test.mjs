import assert from "node:assert/strict";
import test from "node:test";
import { minimatch } from "minimatch";
import { resolveVendorResourceFilters, shouldStageWindowsAgentRpcCli } from "./packaged-resource-policy.mjs";

// electron-builder 的 extraResources filter：命中任一正向模式、且不命中任何取反模式才会复制。
function isPackaged(relativePath, filters) {
	const matches = (pattern) => minimatch(relativePath, pattern, { dot: true });
	const positive = filters.filter((pattern) => !pattern.startsWith("!"));
	const negative = filters.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
	return positive.some(matches) && !negative.some(matches);
}

const macNodeRoot = "node/node-v22.22.2-darwin-arm64";

test("macOS vendor Node keeps everything the managed runtime executes", () => {
	const filters = resolveVendorResourceFilters();
	for (const path of [
		`${macNodeRoot}/bin/node`,
		`${macNodeRoot}/bin/npm`,
		`${macNodeRoot}/lib/node_modules/npm/bin/npm-cli.js`,
		`${macNodeRoot}/lib/node_modules/npm/node_modules/node-gyp/lib/configure.js`,
		`${macNodeRoot}/lib/node_modules/corepack/dist/corepack.js`,
		`${macNodeRoot}/LICENSE`,
		`${macNodeRoot}/README.md`,
	]) {
		assert.ok(isPackaged(path, filters), `${path} must stay in the package`);
	}
});

test("macOS vendor Node drops headers, manuals and the changelog", () => {
	const filters = resolveVendorResourceFilters();
	for (const path of [
		`${macNodeRoot}/include`,
		`${macNodeRoot}/include/node/node.h`,
		`${macNodeRoot}/include/node/openssl/archs/darwin64-arm64-cc/asm/include/openssl/opensslconf.h`,
		`${macNodeRoot}/share`,
		`${macNodeRoot}/share/man/man1/node.1`,
		`${macNodeRoot}/CHANGELOG.md`,
	]) {
		assert.ok(!isPackaged(path, filters), `${path} must be excluded`);
	}
});

test("vendor filters leave Python headers, upstream archives and the pdb rule intact", () => {
	const filters = resolveVendorResourceFilters();
	// Python include/ 是 pip 编译 C 扩展的能力边界，不随 Node 一起裁剪。
	assert.ok(isPackaged("python/python/include/python3.13/Python.h", filters));
	assert.ok(isPackaged("python/python/lib/python3.13/ensurepip/__init__.py", filters));
	assert.ok(isPackaged("node/node-v22.22.2-win-x64.zip", filters));
	assert.ok(isPackaged("node/node-v22.22.2-linux-x64.tar.xz", filters));
	assert.ok(!isPackaged("python/python/python313.pdb", filters));
});

test("only Windows targets stage the bundled agent-rpc CLI", () => {
	assert.equal(shouldStageWindowsAgentRpcCli(new Set(["win32"])), true);
	assert.equal(shouldStageWindowsAgentRpcCli(new Set(["darwin", "win32"])), true);
	assert.equal(shouldStageWindowsAgentRpcCli(new Set(["darwin"])), false);
	assert.equal(shouldStageWindowsAgentRpcCli(new Set(["linux"])), false);
});
