// @vitest-environment jsdom
import { createStore } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import { parseSidebarSessionView, sidebarSessionViewAtom } from "./project-atoms";

const STORAGE_KEY = "vetta-sidebar-session-view";
const DEFAULT_VIEW = { grouping: "project", sort: "updated", scope: "active" };

afterEach(() => localStorage.removeItem(STORAGE_KEY));

describe("sidebar session view preference", () => {
	it("defaults to project grouping sorted by latest reply, showing only in-progress sessions", () => {
		expect(createStore().get(sidebarSessionViewAtom)).toEqual(DEFAULT_VIEW);
	});

	it("updates one field at a time and persists the whole view", () => {
		const store = createStore();
		store.set(sidebarSessionViewAtom, { grouping: "flat" });
		store.set(sidebarSessionViewAtom, { sort: "created" });
		store.set(sidebarSessionViewAtom, { scope: "all" });

		const expected = { grouping: "flat", sort: "created", scope: "all" };
		expect(store.get(sidebarSessionViewAtom)).toEqual(expected);
		expect(parseSidebarSessionView(JSON.parse(localStorage.getItem(STORAGE_KEY) as string))).toEqual(expected);
	});

	it("falls back field by field for unusable stored values", () => {
		expect(parseSidebarSessionView(null)).toEqual(DEFAULT_VIEW);
		expect(parseSidebarSessionView({ schemaVersion: 99, grouping: "flat", sort: "created", scope: "all" })).toEqual(
			DEFAULT_VIEW,
		);
		expect(parseSidebarSessionView({ schemaVersion: 1, grouping: "flat", sort: "nope", scope: "nope" })).toEqual({
			grouping: "flat",
			sort: "updated",
			scope: "active",
		});
	});

	it("shows only in-progress sessions for a view saved before the scope option existed", () => {
		expect(parseSidebarSessionView({ schemaVersion: 1, grouping: "flat", sort: "created" })).toEqual({
			grouping: "flat",
			sort: "created",
			scope: "active",
		});
	});
});
