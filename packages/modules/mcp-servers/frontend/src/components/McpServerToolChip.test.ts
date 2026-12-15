import type { McpServerToolResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { screen } from '@testing-library/vue';

import McpServerToolChip from './McpServerToolChip.vue';

const tool: McpServerToolResponse = {
	id: '0190a8d6-4a2e-7000-8000-0000000000a1',
	serverId: '0190a8d6-4a2e-7000-8000-000000000001',
	kind: 'workflow',
	targetId: 'wf-1',
	toolName: 'post_to_slack',
	description: 'Posts a message to Slack.',
	draftSource: 'defaults',
	position: 0,
	brokenReason: null,
	createdAt: '2026-12-01T10:00:00.000Z',
	updatedAt: '2026-12-01T10:00:00.000Z',
};

const renderComponent = createComponentRenderer(McpServerToolChip);

describe('McpServerToolChip', () => {
	it('omits the unpublished pencil icon when the capability matches the published version', () => {
		renderComponent({ props: { tool } });

		expect(screen.queryByTestId('mcp-tool-chip-unpublished')).not.toBeInTheDocument();
	});

	it.each(['added', 'changed'] as const)(
		'shows the pencil icon when the capability is %s since the last publish',
		(change) => {
			renderComponent({ props: { tool, unpublishedChange: change } });

			const icon = screen.getByTestId('mcp-tool-chip-unpublished');
			expect(icon).toBeInTheDocument();
			expect(icon).toHaveAttribute('data-unpublished-change', change);
		},
	);
});
