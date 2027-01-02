import { CODING_AGENT_SWARM_READ_VIEW, type CodingAgentSwarmView } from "@vetta/coding-agent/session-extensions";
import type { RemoteEventName, RemoteSwarmView } from "@vetta/remote-control";
import { getAppLogger } from "../logger.js";
import type { RemoteMirrorRuntime, SwarmReach, TrackedSession } from "./desktop-remote-mirror-types.js";
import { toRemoteSwarm, toRemoteSwarmDetail } from "./remote-swarm.js";
import { describe } from "./remote-transcript.js";

const log = getAppLogger("remote-mirror");

const SWARM_VIEW_FOR: Readonly<Record<SwarmReach, (view: CodingAgentSwarmView | null) => RemoteSwarmView | null>> = {
	card: toRemoteSwarm,
	panel: toRemoteSwarmDetail,
};

/** 面向已订阅手机端按视图档位（card / panel）节流去重推送蜂群状态。 */
export class RemoteSwarmBroadcaster {
	/** Phones that asked for `session.swarm`; released apps never do and do not know the event. */
	private readonly devices = new Map<string, SwarmReach>();

	constructor(
		private readonly runtime: Pick<RemoteMirrorRuntime, "hasSessionExtension" | "invokeSessionExtension">,
		private readonly emitTo: (
			deviceId: string,
			name: RemoteEventName,
			payload?: unknown,
			sessionId?: string,
		) => Promise<unknown>,
		private readonly coalesceMs: number,
	) {}

	registerDevice(deviceId: string | undefined, reach: SwarmReach): void {
		if (deviceId) this.devices.set(deviceId, reach);
	}

	forgetDevice(deviceId: string): void {
		this.devices.delete(deviceId);
	}

	clearDevices(): void {
		this.devices.clear();
	}

	async readView(sessionId: string, reach: SwarmReach): Promise<RemoteSwarmView | null> {
		if (!this.runtime.hasSessionExtension(sessionId, CODING_AGENT_SWARM_READ_VIEW)) return null;
		try {
			const view = await this.runtime.invokeSessionExtension(sessionId, CODING_AGENT_SWARM_READ_VIEW, undefined);
			return SWARM_VIEW_FOR[reach](view);
		} catch (error) {
			log.debug("remote mirror could not read the swarm", { error: describe(error) });
			return null;
		}
	}

	/** A swarm pushes its whole view on every change; the phone gets the latest one per window. */
	queue(tracked: TrackedSession, view: CodingAgentSwarmView | null): void {
		if (this.devices.size === 0) return;
		tracked.pendingSwarm = { view };
		if (tracked.swarmTimer) return;
		tracked.swarmTimer = setTimeout(() => {
			tracked.swarmTimer = undefined;
			const pending = tracked.pendingSwarm;
			tracked.pendingSwarm = undefined;
			if (pending) void this.push(tracked, pending.view);
		}, this.coalesceMs);
	}

	private async push(tracked: TrackedSession, view: CodingAgentSwarmView | null): Promise<void> {
		const subscribers = [...this.devices];
		for (const reach of ["card", "panel"] as const) {
			const targets = subscribers.filter(([, wanted]) => wanted === reach);
			if (targets.length === 0) continue;
			const update = { swarm: SWARM_VIEW_FOR[reach](view) };
			const serialized = JSON.stringify(update);
			if (serialized === tracked.pushedSwarm[reach]) continue;
			tracked.pushedSwarm[reach] = serialized;
			for (const [deviceId] of targets) {
				try {
					await this.emitTo(deviceId, "session.swarm", update, tracked.handle.key);
				} catch (error) {
					log.debug("remote swarm push failed", { error: describe(error) });
				}
			}
		}
	}
}
