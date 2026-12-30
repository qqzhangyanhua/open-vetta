import { describe, expect, it } from "vitest";
import { createActionRpcClient, createHostRpcClient, startActionRpcServer, startLocalRpcServer } from "../src/index.js";

function createStubRuntime() {
	return {
		search: async () => [{ id: "demo.action" }],
		describe: async (actionId: string) => ({ id: actionId }),
		run: async (actionId: string, input: unknown) => ({ actionId, input }),
	};
}

describe("Action RPC local server", () => {
	it("rejects startup when the requested port is already in use", async () => {
		const first = await startActionRpcServer(createStubRuntime(), {
			host: "127.0.0.1",
			port: 0,
			token: "secret-token",
		});
		try {
			const boundPort = Number(new URL(first.endpoint.url).port);
			await expect(
				startActionRpcServer(createStubRuntime(), {
					host: "127.0.0.1",
					port: boundPort,
					token: "secret-token",
				}),
			).rejects.toMatchObject({ code: "EADDRINUSE" });
		} finally {
			await first.close();
		}
	});

	it("brackets IPv6 hosts in the returned endpoint URL so clients can connect", async () => {
		const handle = await startActionRpcServer(createStubRuntime(), {
			host: "::1",
			port: 0,
			token: "ipv6-token",
		});
		try {
			expect(handle.endpoint.url).toMatch(/^http:\/\/\[::1\]:\d+$/);
			const result = await createActionRpcClient(handle.endpoint).search();
			expect(result).toEqual([{ id: "demo.action" }]);
		} finally {
			await handle.close();
		}
	});

	it("authenticates bearer tokens of matching and differing lengths", async () => {
		const handle = await startActionRpcServer(createStubRuntime(), {
			host: "127.0.0.1",
			port: 0,
			token: "expected-token",
		});
		try {
			const client = createActionRpcClient(handle.endpoint);
			expect(await client.describe("appearance.theme")).toEqual({ id: "appearance.theme" });

			for (const badToken of ["expected-tokeX", "short", ""]) {
				const res = await fetch(new URL("/rpc", handle.endpoint.url), {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${badToken}`,
					},
					body: JSON.stringify({ id: "req-1", method: "actions.search" }),
				});
				expect(await res.json()).toMatchObject({
					ok: false,
					error: { code: "UNAUTHORIZED" },
				});
			}
		} finally {
			await handle.close();
		}
	});

	it("dispatches host.call requests when a host runtime is mounted and rejects when absent", async () => {
		const withoutHost = await startActionRpcServer(createStubRuntime(), {
			host: "127.0.0.1",
			port: 0,
			token: "host-token",
		});
		try {
			await expect(createHostRpcClient(withoutHost.endpoint).call("status", { cwd: "/work" })).rejects.toMatchObject(
				{ code: "HOST_RPC_NOT_AVAILABLE" },
			);
		} finally {
			await withoutHost.close();
		}

		const withHost = await startLocalRpcServer(
			{
				actions: createStubRuntime(),
				host: {
					call: async (command, input) => ({
						command,
						echo: input as Record<string, string>,
					}),
				},
			},
			{ host: "127.0.0.1", port: 0, token: "host-token" },
		);
		try {
			const res = await createHostRpcClient(withHost.endpoint).call("worktree.list", {
				cwd: "/work/repo",
			});
			expect(res).toEqual({
				command: "worktree.list",
				echo: { cwd: "/work/repo" },
			});
		} finally {
			await withHost.close();
		}
	});
});
