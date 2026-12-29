import type { TokenEstimate, TokenEstimateRequest, TokenEstimator } from "./contracts.js";

/** Zero-allocation Unicode code point count, matching `Array.from(text).length` for all UTF-16 strings. */
export function countUnicodeCodePoints(text: string): number {
	const len = text.length;
	let count = len;
	for (let index = 0; index < len; index += 1) {
		const code = text.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff && index + 1 < len) {
			const next = text.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				count -= 1;
				index += 1;
			}
		}
	}
	return count;
}

export interface HeuristicTokenEstimatorOptions {
	readonly charactersPerToken?: number;
	readonly tokenizerId?: string;
}

export class HeuristicTokenEstimator implements TokenEstimator {
	readonly #charactersPerToken: number;
	readonly #tokenizerId: string;

	constructor(options: HeuristicTokenEstimatorOptions = {}) {
		this.#charactersPerToken = options.charactersPerToken ?? 4;
		if (!Number.isFinite(this.#charactersPerToken) || this.#charactersPerToken <= 0) {
			throw new RangeError("charactersPerToken must be a positive finite number");
		}
		this.#tokenizerId = options.tokenizerId ?? `chars-per-token:${this.#charactersPerToken}`;
	}

	estimate(request: TokenEstimateRequest): TokenEstimate {
		const characters = request.characters ?? countUnicodeCodePoints(request.content);
		return {
			tokens: Math.ceil(characters / this.#charactersPerToken),
			method: "heuristic",
			tokenizerId: this.#tokenizerId,
		};
	}
}
