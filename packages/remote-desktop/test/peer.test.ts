import { describe, expect, it, vi } from "vitest";
import { REMOTE_DESKTOP_ICE_SERVERS, RemoteDesktopHost } from "../src/index.js";

describe("remote desktop ICE servers", () => {
	it("uses STUN only, and no server a proxy would carry", () => {
		const urls = REMOTE_DESKTOP_ICE_SERVERS.flatMap((server) => [server.urls].flat());
		expect(urls.length).toBeGreaterThan(1);
		expect(urls.every((url) => url.startsWith("stun:"))).toBe(true);
		expect(REMOTE_DESKTOP_ICE_SERVERS.some((server) => server.credential !== undefined)).toBe(false);
		expect(urls.filter((url) => /google|cloudflare/.test(url))).toEqual([]);
	});
});

describe("remote desktop host negotiation", () => {
	it.each(["failed", "closed"] as const)(
		"releases control when the peer becomes %s before its data channel closes",
		async (state) => {
			const peer = fakePeerConnection();
			const closed: string[] = [];
			const host = new RemoteDesktopHost(
				{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
				() => undefined,
				() => undefined,
				{ onMessage: () => undefined, onClose: (reason) => closed.push(reason ?? "") },
			);
			await host.start(undefined, { waitForPeerReady: true });
			await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
			const control = peer.channels[1];
			Object.defineProperty(control, "readyState", { value: "open", configurable: true });
			peer.setConnectionState("connected");
			host.sendControl("before interruption");
			peer.setConnectionState("disconnected");
			expect(closed).toEqual([]);
			peer.setConnectionState(state);
			expect(closed).toEqual([`peer ${state}`]);
			expect(() => host.sendControl("after interruption")).toThrow("not open");
			control.onclose?.(new Event("close"));
			expect(closed).toHaveLength(1);
			host.close();
		},
	);

	it("waits for a relay peer-ready event before sending the offer", async () => {
		const peer = fakePeerConnection();
		const sent: unknown[] = [];
		const host = new RemoteDesktopHost(
			{
				sessionId: "pairing_0123456789abcdefghijklmnop",
				createPeerConnection: () => peer.connection,
			},
			(signal) => {
				sent.push(signal);
			},
			() => undefined,
		);

		await host.start(fakeStream(), { waitForPeerReady: true });
		expect(peer.offerCalls).toEqual([]);
		expect(sent).toEqual([]);

		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });

		expect(peer.offerCalls).toHaveLength(1);
		expect(sent).toEqual([
			{
				type: "offer",
				protocolVersion: 1,
				sessionId: "pairing_0123456789abcdefghijklmnop",
				sdp: "v=0\r\n",
			},
		]);

		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		expect(peer.offerCalls.at(-1)).toEqual({ iceRestart: true });
	});

	it("starts over when a new viewer comes online after the host already offered", async () => {
		const peer = fakePeerConnection();
		let replacedCount = 0;
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);
		await host.start(undefined, {
			waitForPeerReady: true,
			onViewerReplaced: () => {
				replacedCount += 1;
			},
		});
		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		expect(peer.offerCalls).toHaveLength(1);
		expect(replacedCount).toBe(0);

		// The first viewer never answered, and another one arrives.
		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		expect(replacedCount).toBe(1);
		expect(peer.offerCalls).toHaveLength(1);
	});

	it("closes the control channel before replacing a disconnected viewer", async () => {
		vi.useFakeTimers();
		try {
			const peer = fakePeerConnection();
			const events: string[] = [];
			const host = new RemoteDesktopHost(
				{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
				() => undefined,
				() => undefined,
				{
					onMessage: () => undefined,
					onClose: (reason) => events.push(`close:${reason ?? ""}`),
				},
			);
			await host.start(undefined, {
				waitForPeerReady: true,
				onViewerReplaced: () => events.push("replaced"),
			});
			await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
			Object.defineProperty(peer.channels[1], "readyState", { value: "open", configurable: true });
			peer.setConnectionState("connected");

			// Phone drops to disconnected while rejoining signaling, then never recovers within grace.
			await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
			peer.setConnectionState("disconnected");
			await vi.advanceTimersByTimeAsync(5_000);

			expect(events).toEqual(["close:viewer replaced (disconnected)", "replaced"]);
			expect(() => host.sendControl("after viewer replaced")).toThrow("not open");
		} finally {
			vi.useRealTimers();
		}
	});

	it("closes the control channel when peer_ready replaces a non-connected peer", async () => {
		const peer = fakePeerConnection();
		const events: string[] = [];
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
			{
				onMessage: () => undefined,
				onClose: (reason) => events.push(`close:${reason ?? ""}`),
			},
		);
		await host.start(undefined, {
			waitForPeerReady: true,
			onViewerReplaced: () => events.push("replaced"),
		});
		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		Object.defineProperty(peer.channels[1], "readyState", { value: "open", configurable: true });
		peer.setConnectionState("disconnected");

		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		expect(events).toEqual(["close:viewer replaced", "replaced"]);
		expect(() => host.sendControl("after replacement")).toThrow("not open");
	});

	it("keeps a connected viewer that rejoins signaling, and starts over only if the connection then drops", async () => {
		const peer = fakePeerConnection();
		let replacedCount = 0;
		const states: string[] = [];
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);
		await host.start(undefined, {
			waitForPeerReady: true,
			onViewerReplaced: () => {
				replacedCount += 1;
			},
			onConnectionStateChange: (state) => states.push(state),
		});
		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		peer.setConnectionState("connected");

		// The relay restarted and the phone's signaling came back; the direct link stayed up.
		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		expect(replacedCount).toBe(0);
		expect(peer.offerCalls).toHaveLength(1);

		// It was a new viewer after all: the old one's connection goes away.
		peer.setConnectionState("failed");
		expect(replacedCount).toBe(1);
		expect(states).toEqual(["connected", "failed"]);
	});

	it("rides out a brief disconnect of a rejoined viewer, and starts over once it lasts", async () => {
		vi.useFakeTimers();
		try {
			const peer = fakePeerConnection();
			let replacedCount = 0;
			const host = new RemoteDesktopHost(
				{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
				() => undefined,
				() => undefined,
			);
			await host.start(undefined, {
				waitForPeerReady: true,
				onViewerReplaced: () => {
					replacedCount += 1;
				},
			});
			await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
			peer.setConnectionState("connected");
			await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });

			// A network blip: ICE recovers on its own.
			peer.setConnectionState("disconnected");
			await vi.advanceTimersByTimeAsync(3_000);
			peer.setConnectionState("connected");
			await vi.advanceTimersByTimeAsync(10_000);
			expect(replacedCount).toBe(0);

			// Gone for good this time.
			peer.setConnectionState("disconnected");
			await vi.advanceTimersByTimeAsync(4_900);
			expect(replacedCount).toBe(0);
			await vi.advanceTimersByTimeAsync(200);
			expect(replacedCount).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("takes a phone's H.264 answer as baseline for the hardware encoder, starting the estimate high", async () => {
		const peer = fakePeerConnection();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);
		await host.start(undefined, { waitForPeerReady: true });
		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });

		await host.acceptSignal({
			type: "answer",
			protocolVersion: 1,
			sessionId: "pairing_0123456789abcdefghijklmnop",
			sdp: [
				"v=0",
				"a=rtpmap:108 H264/90000",
				"a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
				"a=rtpmap:127 H264/90000",
				"a=fmtp:127 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f",
				"a=rtpmap:109 rtx/90000",
				"a=fmtp:109 apt=108",
				"",
			].join("\r\n"),
		});

		expect(peer.remoteDescriptions).toEqual([
			{
				type: "answer",
				sdp: [
					"v=0",
					"a=rtpmap:108 H264/90000",
					"a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f;x-google-start-bitrate=4000",
					"a=rtpmap:127 H264/90000",
					"a=fmtp:127 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f;x-google-start-bitrate=4000",
					"a=rtpmap:109 rtx/90000",
					"a=fmtp:109 apt=108",
					"",
				].join("\r\n"),
			},
		]);
	});

	it("opens a reliable control channel and forwards only text payloads", async () => {
		const peer = fakePeerConnection();
		const messages: string[] = [];
		let openedCount = 0;
		let closedCount = 0;
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
			{
				onOpen: () => {
					openedCount += 1;
				},
				onMessage: (message) => messages.push(message),
				onClose: () => {
					closedCount += 1;
				},
			},
		);

		await host.start(fakeStream(), { waitForPeerReady: true });
		expect(peer.dataChannelSpecs).toEqual([
			{ label: "vetta-input-v1", init: { ordered: true } },
			{ label: "vetta-control-v2", init: { ordered: true } },
			{ label: "vetta-view-v1", init: { ordered: true } },
		]);
		const control = peer.channels[1];
		control.onopen?.(new Event("open"));
		expect(openedCount).toBe(1);
		control.onmessage?.({ data: '{"type":"hello"}' } as MessageEvent);
		expect(messages).toEqual(['{"type":"hello"}']);

		Object.defineProperty(control, "readyState", { value: "open", configurable: true });
		host.sendControl("sealed");
		expect(control.sent).toEqual(["sealed"]);

		control.onmessage?.({ data: new ArrayBuffer(1) } as MessageEvent);
		expect(control.closeCount).toBe(1);
		expect(closedCount).toBe(0);
	});
});

describe("remote desktop host screen on demand", () => {
	it("ignores a pending statistics read from an unsubscribed screen after reopening", async () => {
		const peer = fakePeerConnection();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);
		await host.start();
		await host.replaceScreen(fakeVideoTrack(2560, 1600));
		let finish: (stats: RTCStatsReport) => void = () => undefined;
		peer.setStats(
			new Promise<RTCStatsReport>((resolve) => {
				finish = resolve;
			}),
		);
		const reading = host.sampleScreen();
		await host.replaceScreen(null);
		await host.replaceScreen(fakeVideoTrack(2560, 1600));
		finish(
			new Map([
				[
					"old",
					{ id: "old", type: "outbound-rtp", kind: "video", timestamp: 1000, encoderImplementation: "OpenH264" },
				],
			]) as unknown as RTCStatsReport,
		);
		expect(await reading).toBeUndefined();
		expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 1 }] });
		host.close();
	});

	it("keeps control through viewing, zoom, overload, recovery and re-subscription", async () => {
		const peer = fakePeerConnection();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
			{ onMessage: () => undefined },
		);
		await host.start();
		const track = fakeVideoTrack(2560, 1600);
		await host.replaceScreen(track);
		Object.defineProperty(peer.channels[1], "readyState", { value: "open" });
		host.sendControl("viewing");
		peer.channels[2].onmessage?.({ data: '{"width":1440,"height":900}' } as MessageEvent);
		await vi.waitFor(() =>
			expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 2560 / 1706 }] }),
		);
		peer.channels[2].onmessage?.({ data: '{"width":3000,"height":1875}' } as MessageEvent);
		let frames = 0;
		let encode = 0;
		for (let second = 0; second <= 16; second++) {
			const overloaded = second <= 3;
			frames += overloaded ? 4 : 30;
			encode += overloaded ? 0.12 : 0.3;
			peer.setStats(
				new Map([
					[
						"out",
						{
							id: "out",
							type: "outbound-rtp",
							kind: "video",
							timestamp: second * 1000,
							framesEncoded: frames,
							totalEncodeTime: encode,
							framesPerSecond: overloaded ? 4 : 30,
							encoderImplementation: "OpenH264",
							mediaSourceId: "source",
							qualityLimitationReason: overloaded ? "bandwidth" : "none",
						},
					],
					["source", { id: "source", framesPerSecond: 30 }],
				]) as unknown as RTCStatsReport,
			);
			await host.sampleScreen();
			if (second === 3)
				expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 2560 / 1526 }] });
		}
		expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 2560 / 1910 }] });
		host.sendControl("recovered");
		await host.replaceScreen(null);
		expect(track.stopCount).toBe(1);
		await host.replaceScreen(fakeVideoTrack());
		host.sendControl("reopened");
		expect(peer.channels[1].sent.at(-1)).toBe("reopened");
		expect(peer.offerCalls).toHaveLength(1);
		host.close();
	});

	it("serializes zoom writes, coalesces duplicate sizes and retries rejected parameters", async () => {
		const peer = fakePeerConnection();
		const { logger, warnEntries } = createTestLogger();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection, logger },
			() => undefined,
			() => undefined,
		);
		await host.start();
		await host.replaceScreen(fakeVideoTrack(2560, 1600));
		let finish: () => void = () => undefined;
		peer.sender.setNextSetParameters(
			(next) =>
				new Promise<void>((resolve) => {
					finish = () => {
						peer.sender.parameters = next;
						resolve();
					};
				}),
		);
		const view = peer.channels[1];
		view.onmessage?.({ data: '{"width":640,"height":400}' } as MessageEvent);
		await Promise.resolve();
		const pendingCalls = peer.sender.setParametersCount;
		view.onmessage?.({ data: '{"width":4320,"height":2700}' } as MessageEvent);
		view.onmessage?.({ data: '{"width":4320,"height":2700}' } as MessageEvent);
		await Promise.resolve();
		expect(peer.sender.setParametersCount).toBe(pendingCalls);
		finish();
		await vi.waitFor(() =>
			expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 1 }] }),
		);
		expect(peer.sender.setParametersCount).toBe(pendingCalls + 1);
		peer.sender.setNextSetParameters(async () => {
			throw new DOMException("stale transaction", "InvalidModificationError");
		});
		await host.noteEncoder("OpenH264");
		expect(warnEntries).toContainEqual([
			"remote desktop video parameters rejected",
			expect.objectContaining({ error: "InvalidModificationError" }),
		]);
		await host.noteEncoder("OpenH264");
		expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 2560 / 1910 }] });
		host.close();
	});

	it("discards late stats and releases a track when closing during replacement", async () => {
		const peer = fakePeerConnection();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);
		await host.start();
		let finish: () => void = () => undefined;
		peer.sender.setNextReplaceTrack(
			(track) =>
				new Promise<void>((resolve) => {
					finish = () => {
						peer.sender.track = track;
						resolve();
					};
				}),
		);
		const track = fakeTrack();
		const replacing = host.replaceScreen(track);
		await Promise.resolve();
		host.close();
		finish();
		await replacing;
		expect(track.stopCount).toBe(1);
		expect(peer.sender.setParametersCount).toBe(0);
		expect(await host.sampleScreen()).toBeUndefined();
	});

	it("opens with an empty video slot and swaps the screen in and out without renegotiating", async () => {
		const peer = fakePeerConnection();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);

		await host.start(undefined, { waitForPeerReady: true });
		await host.acceptSignal({ type: "peer_ready", protocolVersion: 1 });
		expect(peer.transceiverCalls).toEqual([{ kind: "video", init: { direction: "sendonly" } }]);
		expect(peer.codecPreferenceCalls).toEqual([]); // no codec list outside a browser
		expect(peer.addedTracks).toEqual([]);
		expect(peer.sender.track).toBeNull();

		const first = fakeTrack();
		await host.replaceScreen(first);
		expect(peer.sender.track).toBe(first);
		expect(first.contentHint).toBe("detail");
		expect(peer.sender.parameters).toMatchObject({
			degradationPreference: "maintain-framerate",
			encodings: [{ maxBitrate: 12_000_000, maxFramerate: 30 }],
		});

		const second = fakeTrack();
		await host.replaceScreen(second);
		expect(first.stopCount).toBe(1);
		expect(peer.sender.track).toBe(second);

		await host.replaceScreen(null);
		expect(second.stopCount).toBe(1);
		expect(peer.sender.track).toBeNull();
		expect(peer.offerCalls).toHaveLength(1);
	});

	it("sends the screen smaller while Chromium encodes it in software, and full size once hardware is back", async () => {
		const peer = fakePeerConnection();
		const { logger, infoEntries } = createTestLogger();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection, logger },
			() => undefined,
			() => undefined,
		);
		await host.start();
		await host.replaceScreen(fakeVideoTrack(2560, 1600));
		expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 1 }] });

		await host.noteEncoder("OpenH264");
		expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 2560 / 1910 }] });
		expect(infoEntries).toContainEqual([
			"remote desktop encoder changed",
			expect.objectContaining({ software: true }),
		]);

		const calls = peer.sender.setParametersCount;
		await host.noteEncoder("OpenH264");
		expect(peer.sender.setParametersCount).toBe(calls);

		await host.noteEncoder("MediaFoundationVideoEncodeAccelerator");
		expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 1 }] });
	});

	it("sends the screen no larger than the phone says it shows it", async () => {
		const peer = fakePeerConnection();
		const { logger, warnEntries } = createTestLogger();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection, logger },
			() => undefined,
			() => undefined,
		);
		await host.start();
		await host.replaceScreen(fakeVideoTrack(2560, 1600));
		const view = peer.channels[1];

		view.onmessage?.({ data: '{"width":1440,"height":900}' } as MessageEvent);
		await vi.waitFor(() =>
			expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 2560 / 1706 }] }),
		);

		// Zoomed in: full size again.
		view.onmessage?.({ data: '{"width":4320,"height":2700}' } as MessageEvent);
		await vi.waitFor(() =>
			expect(peer.sender.parameters).toMatchObject({ encodings: [{ scaleResolutionDownBy: 1 }] }),
		);

		const calls = peer.sender.setParametersCount;
		view.onmessage?.({ data: '{"width":-1}' } as MessageEvent);
		expect(warnEntries).toContainEqual(["remote desktop invalid view rejected", expect.anything()]);
		expect(peer.sender.setParametersCount).toBe(calls);
	});

	it("refuses to swap the screen of a session started with a fixed stream", async () => {
		const peer = fakePeerConnection();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);
		await host.start(fakeStream());
		await expect(host.replaceScreen(fakeTrack())).rejects.toThrow("fixed screen stream");
	});

	it("stops a track handed to a closed session instead of leaking the capture", async () => {
		const peer = fakePeerConnection();
		const host = new RemoteDesktopHost(
			{ sessionId: "pairing_0123456789abcdefghijklmnop", createPeerConnection: () => peer.connection },
			() => undefined,
			() => undefined,
		);
		await host.start();
		host.close();
		const late = fakeTrack();
		await host.replaceScreen(late);
		expect(late.stopCount).toBe(1);
	});
});

interface FakeTrack extends MediaStreamTrack {
	readonly stopCount: number;
}

interface FakeDataChannel extends RTCDataChannel {
	readonly sent: unknown[];
	readonly closeCount: number;
}

function createTestLogger() {
	const infoEntries: Array<[string, Record<string, unknown> | undefined]> = [];
	const warnEntries: Array<[string, Record<string, unknown> | undefined]> = [];
	return {
		infoEntries,
		warnEntries,
		logger: {
			debug: () => {},
			info: (message: string, meta?: Record<string, unknown>) => {
				infoEntries.push([message, meta]);
			},
			warn: (message: string, meta?: Record<string, unknown>) => {
				warnEntries.push([message, meta]);
			},
		},
	};
}

function fakeTrack(): FakeTrack {
	let stopCount = 0;
	return {
		stop() {
			stopCount += 1;
		},
		get stopCount() {
			return stopCount;
		},
	} as unknown as FakeTrack;
}

function fakeVideoTrack(width?: number, height?: number): FakeTrack {
	let stopCount = 0;
	return {
		kind: "video",
		stop() {
			stopCount += 1;
		},
		get stopCount() {
			return stopCount;
		},
		...(width !== undefined && height !== undefined ? { getSettings: () => ({ width, height }) } : {}),
	} as unknown as FakeTrack;
}

function fakePeerConnection(): {
	readonly connection: RTCPeerConnection;
	readonly offerCalls: Array<RTCOfferOptions | undefined>;
	readonly dataChannelSpecs: Array<{ label: string; init: RTCDataChannelInit | undefined }>;
	readonly channels: FakeDataChannel[];
	readonly transceiverCalls: Array<{ kind: string; init: RTCRtpTransceiverInit | undefined }>;
	readonly codecPreferenceCalls: unknown[][];
	readonly addedTracks: MediaStreamTrack[];
	readonly remoteDescriptions: RTCSessionDescriptionInit[];
	readonly sender: {
		track: MediaStreamTrack | null;
		parameters: Record<string, unknown>;
		readonly setParametersCount: number;
		setNextSetParameters(handler: (next: Record<string, unknown>) => Promise<void>): void;
		setNextReplaceTrack(handler: (track: MediaStreamTrack | null) => Promise<void>): void;
	};
	readonly setConnectionState: (state: RTCPeerConnectionState) => void;
	readonly setStats: (stats: RTCStatsReport | Promise<RTCStatsReport>) => void;
} {
	const offerCalls: Array<RTCOfferOptions | undefined> = [];
	const dataChannelSpecs: Array<{ label: string; init: RTCDataChannelInit | undefined }> = [];
	const channels: FakeDataChannel[] = [];
	const transceiverCalls: Array<{ kind: string; init: RTCRtpTransceiverInit | undefined }> = [];
	const codecPreferenceCalls: unknown[][] = [];
	const addedTracks: MediaStreamTrack[] = [];
	const remoteDescriptions: RTCSessionDescriptionInit[] = [];
	let setParametersCount = 0;
	let nextSetParameters: ((next: Record<string, unknown>) => Promise<void>) | undefined;
	let nextReplaceTrack: ((track: MediaStreamTrack | null) => Promise<void>) | undefined;

	const sender = {
		track: null as MediaStreamTrack | null,
		parameters: { encodings: [{}] } as Record<string, unknown>,
		get setParametersCount() {
			return setParametersCount;
		},
		setNextSetParameters(handler: (next: Record<string, unknown>) => Promise<void>) {
			nextSetParameters = handler;
		},
		setNextReplaceTrack(handler: (track: MediaStreamTrack | null) => Promise<void>) {
			nextReplaceTrack = handler;
		},
		getParameters() {
			return structuredClone(sender.parameters);
		},
		async setParameters(next: Record<string, unknown>) {
			setParametersCount += 1;
			if (nextSetParameters) {
				const handler = nextSetParameters;
				nextSetParameters = undefined;
				return handler(next);
			}
			sender.parameters = next;
		},
		async replaceTrack(track: MediaStreamTrack | null) {
			if (nextReplaceTrack) {
				const handler = nextReplaceTrack;
				nextReplaceTrack = undefined;
				return handler(track);
			}
			sender.track = track;
		},
	};
	let stats: RTCStatsReport | Promise<RTCStatsReport> = new Map() as unknown as RTCStatsReport;
	const connection = {
		addTransceiver(kind: string, init?: RTCRtpTransceiverInit) {
			transceiverCalls.push({ kind, init });
			return {
				sender,
				setCodecPreferences(codecs: unknown[]) {
					codecPreferenceCalls.push(codecs);
				},
			};
		},
		addIceCandidate: async () => undefined,
		addTrack(track: MediaStreamTrack) {
			addedTracks.push(track);
			sender.track = track;
			return sender;
		},
		getStats: async () => stats,
		close: () => undefined,
		connectionState: "new",
		createDataChannel(label: string, init?: RTCDataChannelInit) {
			dataChannelSpecs.push({ label, init });
			const sent: unknown[] = [];
			let closeCount = 0;
			const channel = {
				sent,
				get closeCount() {
					return closeCount;
				},
				close() {
					closeCount += 1;
				},
				onclose: null,
				onerror: null,
				onmessage: null,
				onopen: null,
				readyState: "connecting",
				send(data: unknown) {
					sent.push(data);
				},
			} as unknown as FakeDataChannel;
			channels.push(channel);
			return channel;
		},
		async createOffer(options?: RTCOfferOptions) {
			offerCalls.push(options);
			return { type: "offer" as const, sdp: "v=0\r\n" };
		},
		getSenders: () => [],
		onconnectionstatechange: null,
		onicecandidate: null,
		remoteDescription: null,
		setLocalDescription: async () => undefined,
		async setRemoteDescription(description: RTCSessionDescriptionInit) {
			remoteDescriptions.push(description);
		},
		signalingState: "stable",
	} as unknown as RTCPeerConnection;
	return {
		connection,
		offerCalls,
		dataChannelSpecs,
		channels,
		transceiverCalls,
		codecPreferenceCalls,
		addedTracks,
		remoteDescriptions,
		sender,
		setConnectionState(state) {
			(connection as { connectionState: RTCPeerConnectionState }).connectionState = state;
			connection.onconnectionstatechange?.(new Event("connectionstatechange"));
		},
		setStats(value) {
			stats = value;
		},
	};
}

function fakeStream(): MediaStream {
	const track = fakeVideoTrack();
	return {
		getTracks: () => [track],
		getVideoTracks: () => [track],
	} as unknown as MediaStream;
}
