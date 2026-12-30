export interface TabBarLayoutItem<T extends string> {
	readonly key: T;
	readonly hasIcon: boolean;
	readonly fullWidth: number;
	readonly compactWidth: number;
}

export interface TabBarLayoutResult<T extends string> {
	/** 为 true 时，非激活且带图标的页签收成紧凑图标态，激活页签保持完整标题与关闭按钮。 */
	readonly compact: boolean;
	/** 按可用宽度放不下、需交由下拉菜单收纳的页签 key（保持原顺序）。 */
	readonly overflowKeys: T[];
}

/**
 * 贪心计算溢出 key：始终保证激活页签可见（优先占位），再按顺序从头容纳，放不下即收纳其后全部。
 * 返回保持原顺序的溢出 key 列表。
 */
export function computeTabOverflow<T extends string>(
	items: readonly { readonly key: T }[],
	activeKey: T,
	availableWidth: number,
	widthOf: (key: T) => number,
): T[] {
	if (items.length === 0) return [];
	const visible = new Set<T>();
	let used = 0;
	const take = (key: T): void => {
		used += widthOf(key);
		visible.add(key);
	};
	if (items.some((item) => item.key === activeKey)) take(activeKey);
	for (const item of items) {
		if (visible.has(item.key)) continue;
		const add = widthOf(item.key);
		if (used + add <= availableWidth) {
			used += add;
			visible.add(item.key);
		} else {
			break;
		}
	}
	return items.filter((item) => !visible.has(item.key)).map((item) => item.key);
}

/**
 * 计算页签栏的展示模式与溢出集合：
 * 1. 完整文字全部放得下时保持完整模式；
 * 2. 完整文字会溢出且开启紧凑模式时，将非激活的带图标页签折叠为图标态；
 *    只有确实能多放下至少一个页签时才启用紧凑模式，避免无收益折叠。
 */
export function computeTabBarLayout<T extends string>(
	items: readonly TabBarLayoutItem<T>[],
	activeKey: T,
	availableWidth: number,
	allowCompact: boolean,
): TabBarLayoutResult<T> {
	if (items.length === 0) return { compact: false, overflowKeys: [] };

	const byKey = new Map<T, TabBarLayoutItem<T>>();
	for (const item of items) byKey.set(item.key, item);

	const fullOverflow = computeTabOverflow(items, activeKey, availableWidth, (key) => byKey.get(key)?.fullWidth ?? 0);
	if (!allowCompact || fullOverflow.length === 0) {
		return { compact: false, overflowKeys: fullOverflow };
	}

	const hasCollapsibleInactiveIcon = items.some((item) => item.key !== activeKey && item.hasIcon);
	if (!hasCollapsibleInactiveIcon) {
		return { compact: false, overflowKeys: fullOverflow };
	}

	const compactOverflow = computeTabOverflow(items, activeKey, availableWidth, (key) => {
		const item = byKey.get(key);
		if (!item) return 0;
		return item.key === activeKey || !item.hasIcon ? item.fullWidth : item.compactWidth;
	});

	if (compactOverflow.length < fullOverflow.length) {
		return { compact: true, overflowKeys: compactOverflow };
	}

	return { compact: false, overflowKeys: fullOverflow };
}
