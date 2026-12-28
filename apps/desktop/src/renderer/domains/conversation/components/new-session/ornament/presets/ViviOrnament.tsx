import { motion } from "motion/react";
import { VIVI_FOOTPRINT } from "../ornament-layout";
import type { OrnamentProps } from "../ornament-registry";
import { useOrnamentSlot } from "../useOrnamentSlot";

/**
 * 经典装饰件保留企鹅品牌化站立企鹅素材（302×435，64px 宽时高约 92px，脚底贴近图底，
 * 容器底在输入框顶边下方 19px，因此上抬 16px 让企鹅稳稳站在输入框顶边上）。
 * 冬季 Vivi 保持上游圣诞帽素材（480×271，128px 宽时高约 72px，趴在积雪上）。
 */
const CLASSIC = {
	src: "./new-session/ferret.webp",
	offsetClassName: "bottom-[16px]",
	width: 64,
} as const;
const WINTER = {
	src: "./new-session/vivi-winter.webp",
	offsetClassName: "bottom-px",
	width: VIVI_FOOTPRINT.width,
} as const;

/** 经典 Vivi。 */
export function ViviOrnament(props: OrnamentProps): JSX.Element {
	return <ViviFigure {...props} {...CLASSIC} />;
}

/** 冬季 Vivi：戴圣诞帽；输入框上的积雪与冰霜由 WinterComposerDecor 画。 */
export function ViviWinterOrnament(props: OrnamentProps): JSX.Element {
	return <ViviFigure {...props} {...WINTER} />;
}

/**
 * Vivi：一张静态图，趴在输入框顶边上，前爪和尾巴垂过边沿。
 *
 * 不再播动画、也不给隐藏按钮：不想要就在「设置 - 外观 - 装饰件」里选「无」。
 */
function ViviFigure({
	mounted,
	offsetClassName,
	src,
	width,
}: OrnamentProps & { readonly offsetClassName: string; readonly src: string; readonly width: number }): JSX.Element {
	// 页面被压窄（窗口小、活动面板/侧边栏展开）时插槽放不下素材，整块 Vivi 不渲染。
	const slot = useOrnamentSlot();

	return (
		<motion.div
			initial={{ opacity: 0 }}
			animate={{ opacity: mounted ? 1 : 0 }}
			transition={{ duration: 0.5, delay: 0.2 }}
			// 锚在 hero 根节点上、往下越过「hero mb-3(12) + 选项行 h-7(28) + 行 mb-4(16)」共 56px，
			// 再往下 19px 到容器底 → 75px。选项行尺寸变了要同步这里。
			className="pointer-events-none absolute inset-x-0 -bottom-[75px] z-30 h-20 select-none"
			ref={slot.ref}
		>
			{slot.visible ? (
				<img
					alt=""
					// 右缩进取自 VIVI_FOOTPRINT：选项行要靠同一组数字预留避让宽度。
					className={`pointer-events-none absolute h-auto ${offsetClassName}`}
					data-testid="vivi-ornament"
					draggable={false}
					src={src}
					style={{ right: VIVI_FOOTPRINT.rightOffset, width }}
				/>
			) : null}
		</motion.div>
	);
}
