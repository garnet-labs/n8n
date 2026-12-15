import type { McpServerChangeset } from '@n8n/api-types';
import { ConflictError } from '@n8n/errors';

/** Refuses a publish when the draft moved after the dialog opened, and returns the new changeset. */
export class McpServerPublishStaleError extends ConflictError {
	constructor(changeset: McpServerChangeset) {
		super(
			'The draft changed before the publish finished. Review the new changes and try again.',
			undefined,
			{ reason: 'draft_changed', changeset },
		);
	}
}
