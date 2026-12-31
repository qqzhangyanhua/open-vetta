export { EDIT_TOOL_DESCRIPTION } from "./description.js";
export type {
	EditOperations,
	EditPathPolicy,
	EditToolDetails,
	EditToolOptions,
} from "./edit-contracts.js";
/** The line-numbered diff the edit tool reports, for showing other file changes the same way. */
export { generateDiffString } from "./edit-text.js";
export { createEditTool } from "./edit-tool.js";
export { createEditToolRegistration } from "./registration.js";
export {
	type BlockEditInput,
	BlockEditInputSchema,
	type EditToolInput,
	EditToolInputSchema,
} from "./schema.js";
