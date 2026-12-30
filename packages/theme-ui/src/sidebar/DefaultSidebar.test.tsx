import type { SidebarModel } from "@vetta-org/theme-sdk/sidebar";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DefaultSidebar } from "./DefaultSidebar";

function createModel(): SidebarModel {
	return {
		floating: false,
		width: 240,
		canPinMore: true,
		navIndicatorBounds: null,
		navItems: [
			{
				key: "new-session",
				type: "new-session",
				label: "新会话",
				icon: "icon-[solar--pen-2-linear]",
				active: false,
			},
		],
		moreActive: false,
		moreLabel: "更多",
		moreNavItems: [],
		moreOpen: false,
		setNavItemRef: () => () => undefined,
		setMoreButtonRef: () => undefined,
		setPanelRef: () => undefined,
		actions: {
			collapse: () => undefined,
			moveNavItem: () => undefined,
			openNavItem: () => undefined,
			pinNavItem: () => undefined,
			prefetchNavItem: () => undefined,
			resetNavLayout: () => undefined,
			resize: () => undefined,
			resizeEnd: () => undefined,
			setMoreOpen: () => undefined,
			unpinNavItem: () => undefined,
		},
	} as unknown as SidebarModel;
}

describe("DefaultSidebar searchBar slot and compact navigation", () => {
	it("renders the optional searchBar between topBar and navigation and keeps nav items compact", () => {
		const markup = renderToStaticMarkup(
			<DefaultSidebar
				model={createModel()}
				topBar={<div data-testid="top-bar">top</div>}
				searchBar={<button type="button" data-testid="search-bar">搜索</button>}
				projects={<div data-testid="projects">projects</div>}
				bottomBar={<div data-testid="bottom-bar">bottom</div>}
			/>,
		);

		const topIndex = markup.indexOf('data-testid="top-bar"');
		const searchIndex = markup.indexOf('data-testid="search-bar"');
		const navIndex = markup.indexOf("<nav");
		const projectsIndex = markup.indexOf('data-testid="projects"');

		expect(topIndex).toBeGreaterThan(-1);
		expect(searchIndex).toBeGreaterThan(topIndex);
		expect(navIndex).toBeGreaterThan(searchIndex);
		expect(projectsIndex).toBeGreaterThan(navIndex);
		expect(markup).toContain("py-1 text-[12.5px]");
	});

	it("omits the searchBar container cleanly when searchBar is not supplied", () => {
		const markup = renderToStaticMarkup(
			<DefaultSidebar
				model={createModel()}
				topBar={<div data-testid="top-bar">top</div>}
				projects={<div data-testid="projects">projects</div>}
				bottomBar={<div data-testid="bottom-bar">bottom</div>}
			/>,
		);
		expect(markup).not.toContain('data-testid="search-bar"');
		expect(markup).toContain('data-testid="projects"');
	});
});
