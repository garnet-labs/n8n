import {
	mcpServerDraftVersionIdSchema,
	mcpServerVersionDescriptionSchema,
	mcpServerVersionNameSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class PublishMcpServerDto extends Z.class(
	{
		/** The draft version id that the publish dialog showed. If the draft moved, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema,
		/** The version name stored as the label of the published version. */
		name: mcpServerVersionNameSchema,
		/** Optional description stored as the label description of the published version. */
		description: mcpServerVersionDescriptionSchema.default(''),
	},
	{ strict: true },
) {}
