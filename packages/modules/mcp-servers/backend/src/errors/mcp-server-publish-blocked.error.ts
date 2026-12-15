import type { McpServerPublishBlocker } from '@n8n/api-types';
import { UnprocessableRequestError } from '@n8n/errors';

/** Refuses a publish while a workflow or agent of the draft is not published or cannot be called. */
export class McpServerPublishBlockedError extends UnprocessableRequestError {
	constructor(blockers: McpServerPublishBlocker[]) {
		super(
			'Publish or fix the blocked workflows and agents before you publish this MCP server.',
			undefined,
			{ reason: 'blocked', blockers },
		);
	}
}
