import type { McpServerChangeset, McpServerResponse } from '@n8n/api-types';
import { AGENT_BUILDER_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import McpServerPublishDialog from './McpServerPublishDialog.vue';

const api = vi.hoisted(() => ({
	getMcpServerChangeset: vi.fn(),
	publishMcpServer: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showMessage: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const DRAFT_1 = '0190a8d6-4a2e-7000-8000-0000000000d1';
const DRAFT_2 = '0190a8d6-4a2e-7000-8000-0000000000d2';

function makeChangeset(overrides: Partial<McpServerChangeset> = {}): McpServerChangeset {
	return {
		draftVersionId: DRAFT_1,
		isFirstPublish: false,
		nextVersionNumber: 4,
		hasChanges: true,
		name: { before: 'Marketing tools', after: 'Marketing tools' },
		slug: { before: 'marketing-tools', after: 'marketing-tools' },
		description: { before: 'Old', after: 'Old' },
		capabilities: {
			node: [
				{
					id: '0190a8d6-4a2e-7000-8000-0000000000a1',
					kind: 'node',
					change: 'added',
					toolName: 'post_to_slack',
					previousToolName: null,
				},
			],
			skill: [],
			workflow: [],
			agent: [],
		},
		blockers: [],
		...overrides,
	};
}

const publishedServer: McpServerResponse = {
	id: SERVER_ID,
	projectId: 'project-1',
	project: { name: 'Marketing', type: 'team' },
	name: 'Marketing tools',
	slug: 'marketing-tools',
	description: 'Old',
	draftVersionId: DRAFT_1,
	status: 'published',
	hasPendingChanges: false,
	publishedVersionNumber: 4,
	createdAt: '2026-12-01T10:00:00.000Z',
	updatedAt: '2026-12-12T10:00:00.000Z',
};

const blank = { render: () => null };
const renderComponent = createComponentRenderer(McpServerPublishDialog);

async function renderDialog() {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', component: blank },
			{ path: '/workflow/:workflowId', name: VIEWS.WORKFLOW, component: blank },
			{ path: '/projects/:projectId/agents/:agentId', name: AGENT_BUILDER_VIEW, component: blank },
		],
	});
	await router.push('/');
	await router.isReady();
	return renderComponent({
		props: { open: true, projectId: 'project-1', serverId: SERVER_ID },
		global: { plugins: [router] },
	});
}

describe('McpServerPublishDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('fills version name and description from the changeset, restores them with "Fill in from the changes", and publishes with a "Published v4" toast', async () => {
		api.getMcpServerChangeset.mockResolvedValue(makeChangeset());
		api.publishMcpServer.mockResolvedValue(publishedServer);

		const { emitted } = await renderDialog();

		const nameInput = await screen.findByTestId('mcp-server-publish-version-name');
		const descriptionInput = screen.getByTestId('mcp-server-publish-description');
		expect(nameInput).toHaveValue('Add post_to_slack');
		expect(descriptionInput).toHaveValue('Added: post_to_slack');
		expect(screen.queryByTestId('mcp-server-publish-fill-from-changes')).not.toBeInTheDocument();

		// Edit both fields; "Fill in from the changes" appears and restores them.
		await userEvent.clear(nameInput);
		await userEvent.type(nameInput, 'Custom name');
		await userEvent.clear(descriptionInput);
		await userEvent.type(descriptionInput, 'Custom description');

		const fillButton = screen.getByTestId('mcp-server-publish-fill-from-changes');
		expect(fillButton).toHaveTextContent('Fill in from the changes');
		await userEvent.click(fillButton);
		expect(nameInput).toHaveValue('Add post_to_slack');
		expect(descriptionInput).toHaveValue('Added: post_to_slack');

		// Publish sends draftVersionId, name, and description, and shows "Published v4".
		await userEvent.click(screen.getByTestId('mcp-server-publish-confirm'));

		await waitFor(() => {
			expect(api.publishMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', SERVER_ID, {
				draftVersionId: DRAFT_1,
				name: 'Add post_to_slack',
				description: 'Added: post_to_slack',
			});
		});
		expect(toast.showMessage).toHaveBeenCalledWith({
			type: 'success',
			title: 'Published v4',
		});
		expect(emitted('published')).toEqual([[publishedServer]]);
		expect(emitted('update:open')).toEqual([[false]]);
	});

	it('lists blockers with links and keeps Publish disabled while blockers exist', async () => {
		api.getMcpServerChangeset.mockResolvedValue(
			makeChangeset({
				blockers: [
					{
						toolId: '0190a8d6-4a2e-7000-8000-0000000000b1',
						kind: 'workflow',
						targetId: 'wf-draft',
						toolName: 'send_invoice',
						sourceName: 'Send invoice',
						reason: 'not_published',
					},
					{
						toolId: '0190a8d6-4a2e-7000-8000-0000000000b2',
						kind: 'agent',
						targetId: 'agent-draft',
						toolName: 'support_bot',
						sourceName: 'Support bot',
						reason: 'not_published',
					},
				],
			}),
		);

		await renderDialog();

		const callout = await screen.findByTestId('mcp-server-publish-blockers');
		expect(callout).toHaveTextContent('Publish these first');
		expect(screen.getByRole('link', { name: 'Send invoice' })).toHaveAttribute(
			'href',
			'/workflow/wf-draft',
		);
		expect(screen.getByRole('link', { name: 'Support bot' })).toHaveAttribute(
			'href',
			'/projects/project-1/agents/agent-draft',
		);
		expect(screen.getByTestId('mcp-server-publish-confirm')).toBeDisabled();
	});

	it('re-fills the fields from the new changeset when POST publish answers 409', async () => {
		api.getMcpServerChangeset.mockResolvedValue(makeChangeset());
		const newerChangeset = makeChangeset({
			draftVersionId: DRAFT_2,
			capabilities: {
				node: [
					{
						id: '0190a8d6-4a2e-7000-8000-0000000000a1',
						kind: 'node',
						change: 'added',
						toolName: 'post_to_slack',
						previousToolName: null,
					},
				],
				skill: [
					{
						id: '0190a8d6-4a2e-7000-8000-0000000000a2',
						kind: 'skill',
						change: 'added',
						toolName: 'brand_voice',
						previousToolName: null,
					},
				],
				workflow: [],
				agent: [],
			},
		});
		api.publishMcpServer.mockRejectedValueOnce(
			new ResponseError('Draft changed', {
				httpStatusCode: 409,
				meta: { reason: 'draft_changed', changeset: newerChangeset },
			}),
		);

		const { emitted } = await renderDialog();

		const nameInput = await screen.findByTestId('mcp-server-publish-version-name');
		expect(nameInput).toHaveValue('Add post_to_slack');

		await userEvent.click(screen.getByTestId('mcp-server-publish-confirm'));

		await screen.findByTestId('mcp-server-publish-stale');
		expect(nameInput).toHaveValue('Add post_to_slack and brand_voice');
		expect(screen.getByTestId('mcp-server-publish-description')).toHaveValue(
			'Added: post_to_slack, brand_voice',
		);
		expect(emitted('draft-changed')).toHaveLength(1);
	});
});
