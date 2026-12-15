import {
	CUSTOM_MCP_SERVERS_FLAG,
	CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	type McpServerChangeset,
	type McpServerDetailResponse,
	type McpServerResponse,
} from '@n8n/api-types';
import { McpServersConfig } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerConnection,
	createMcpServerTool,
	findMcpServer,
	findMcpServerConnections,
	findMcpServerPublishEvents,
	findMcpServerVersions,
} from '@n8n/backend-module-mcp-servers/testing';
import { EventService, PostHogClient } from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { INode } from 'n8n-workflow';
import { v7 as uuidv7 } from 'uuid';
import type { MockInstance } from 'vitest';

import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { SkillsGate } from '@/modules/skills';
import { createSkill, deleteAllSkills } from '@/modules/skills/testing';
import { SecuritySettingsService } from '@/services/security-settings.service';

import { createAgent } from '../shared/db/agents';
import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { createMember, createOwner } from '../shared/db/users';
import * as utils from '../shared/utils/';

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

const testServer = utils.setupTestServer({
	endpointGroups: ['mcp-servers'],
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'skills', 'mcp-servers'],
});

const TRIGGER: INode = {
	id: 'trigger',
	name: 'Start',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: { values: [{ name: 'email', type: 'string' }] },
	},
};

const MANUAL_TRIGGER: INode = {
	id: 'manual',
	name: 'Manual',
	type: 'n8n-nodes-base.manualTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const PUBLISHED_AGENT_SCHEMA = {
	name: 'Copywriter',
	description: 'Writes on-brand posts.',
	model: '',
	instructions: 'You write posts for the marketing team.',
};

let owner: User;
let admin: User;
let editor: User;
let viewer: User;
let chatUser: User;
let project: Project;
let emit: MockInstance<EventService['emit']>;

const serversPath = (projectId = project.id) => `/projects/${projectId}/mcp-servers`;
const serverPath = (serverId: string, projectId = project.id) =>
	`${serversPath(projectId)}/${serverId}`;

function setFlag(on: boolean) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
}

async function createDraftServer(
	body: { name: string; slug: string; description?: string },
	projectId = project.id,
	user = owner,
): Promise<McpServerResponse> {
	const response = await testServer
		.authAgentFor(user)
		.post(serversPath(projectId))
		.send(body)
		.expect(200);
	return response.body.data as McpServerResponse;
}

async function createPublishedAgent(name: string, inProject = project) {
	const agent = await createAgent({ name, projectId: inProject.id, integrations: [] });
	const versionId = uuidv7();
	await Container.get(AgentHistoryRepository).saveVersion(
		{
			agentId: agent.id,
			versionId,
			schema: { ...PUBLISHED_AGENT_SCHEMA, name } as never,
			tools: {},
			savedBy: 'Test',
		},
		{},
	);
	await Container.get(AgentRepository).update({ id: agent.id }, { activeVersionId: versionId });
	return { agent, versionId };
}

beforeAll(async () => {
	owner = await createOwner();
	admin = await createMember();
	editor = await createMember();
	viewer = await createMember();
	chatUser = await createMember();
	project = await createTeamProject('Marketing', owner);
	await linkUserToProject(admin, project, 'project:admin');
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	await linkUserToProject(chatUser, project, 'project:chatUser');
});

beforeEach(async () => {
	Container.get(McpServersConfig).previewAndPublish = true;
	await clearMcpServerTables();
	await deleteAllSkills();
	const ds = Container.get(DataSource);
	await ds.getRepository(AgentHistory).delete({});
	await Container.get(AgentRepository).delete({});
	setFlag(true);
	vi.spyOn(Container.get(SkillsGate), 'isEnabled', 'get').mockReturnValue(true);
	emit = vi.spyOn(Container.get(EventService), 'emit');
});

afterEach(() => {
	Container.get(McpServersConfig).previewAndPublish = false;
	vi.restoreAllMocks();
});

describe('Custom MCP server publish flow (previewAndPublish on)', () => {
	it('keeps a new server unpublished until publish, then assigns v1, stores label, records dependencies, and emits mcp-server-published', async () => {
		const workflow = await createActiveWorkflow(
			{ name: 'Send invoice', nodes: [TRIGGER], connections: {} },
			project,
		);
		const { agent, versionId: agentVersionId } = await createPublishedAgent('Support helper');
		const skill = await createSkill({
			projectId: project.id,
			content: { name: 'Brand voice', description: 'Write in our voice' },
		});

		const created = await createDraftServer({
			name: 'Sales tools',
			slug: 'sales-tools',
			description: 'Tools for sales.',
		});
		expect(created).toMatchObject({
			status: 'unpublished',
			hasPendingChanges: true,
			publishedVersionNumber: null,
		});

		// Add a workflow, an agent, and a skill to the draft.
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/agent-tools`)
			.send({ agentId: agent.id })
			.expect(200);
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/skills`)
			.send({ skillIds: [skill.id] })
			.expect(200);

		// Detail marks every capability on an unpublished server as added.
		const detailRes = await testServer.authAgentFor(editor).get(serverPath(created.id)).expect(200);
		const detail = detailRes.body.data as McpServerDetailResponse;
		expect(detail.tools.map((t) => [t.toolName, t.unpublishedChange])).toEqual([
			['send_invoice', 'added'],
			['support_helper', 'added'],
			['Brand voice', 'added'],
		]);

		// GET changeset returns the pairs, grouped capabilities, no blockers, and current draft id.
		const changesetRes = await testServer
			.authAgentFor(editor)
			.get(`${serverPath(created.id)}/changeset`)
			.expect(200);
		const changeset = changesetRes.body.data as McpServerChangeset;
		expect(changeset).toMatchObject({
			draftVersionId: detail.draftVersionId,
			isFirstPublish: true,
			nextVersionNumber: 1,
			hasChanges: true,
			name: { before: null, after: 'Sales tools' },
			slug: { before: null, after: 'sales-tools' },
			description: { before: null, after: 'Tools for sales.' },
			blockers: [],
		});
		expect(changeset.capabilities.workflow).toEqual([
			expect.objectContaining({ change: 'added', toolName: 'send_invoice' }),
		]);
		expect(changeset.capabilities.agent).toEqual([
			expect.objectContaining({ change: 'added', toolName: 'support_helper' }),
		]);
		expect(changeset.capabilities.skill).toEqual([
			expect.objectContaining({ change: 'added', toolName: 'Brand voice' }),
		]);

		// Publish the draft.
		const publishRes = await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/publish`)
			.send({
				draftVersionId: changeset.draftVersionId,
				name: 'Initial release',
				description: 'Added: send_invoice, support_helper, Brand voice',
			})
			.expect(200);
		const published = publishRes.body.data as McpServerResponse;
		expect(published).toMatchObject({
			status: 'published',
			hasPendingChanges: false,
			publishedVersionNumber: 1,
			draftVersionId: changeset.draftVersionId,
		});

		// Database records version number 1, label, published pointer, and dependency versions.
		const row = await findMcpServer(created.id);
		expect(row?.publishedVersionId).toBe(changeset.draftVersionId);
		const versions = await findMcpServerVersions(created.id);
		const publishedVersion = versions.find((v) => v.id === changeset.draftVersionId);
		expect(publishedVersion).toMatchObject({
			number: 1,
			labelName: 'Initial release',
			labelDescription: 'Added: send_invoice, support_helper, Brand voice',
		});

		const events = await findMcpServerPublishEvents(created.id);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			versionId: changeset.draftVersionId,
			event: 'published',
			userId: editor.id,
		});
		expect(events[0].dependencies).toEqual(
			expect.arrayContaining([
				{ kind: 'workflow', targetId: workflow.id, versionId: workflow.activeVersionId },
				{ kind: 'agent', targetId: agent.id, versionId: agentVersionId },
				{ kind: 'skill', targetId: skill.id, versionId: skill.versionId },
			]),
		);

		// Event bus receives mcp-server-published.
		expect(emit).toHaveBeenCalledWith('mcp-server-published', {
			serverId: created.id,
			projectId: project.id,
			userId: editor.id,
			source: 'ui',
			versionId: changeset.draftVersionId,
			versionNumber: 1,
			capabilityCount: 3,
			changedCapabilityCount: 3,
			isFirstPublish: true,
		});

		// After publish, detail tools have no unpublishedChange.
		const afterDetail = (
			await testServer.authAgentFor(editor).get(serverPath(created.id)).expect(200)
		).body.data as McpServerDetailResponse;
		expect(afterDetail.tools.every((t) => t.unpublishedChange === undefined)).toBe(true);
	});

	it('tracks Added, Changed (by stable key), Removed capabilities and name/slug/description pairs across publishes', async () => {
		const wfKept = await createActiveWorkflow(
			{ name: 'Keep report', nodes: [TRIGGER], connections: {} },
			project,
		);
		const wfEdited = await createActiveWorkflow(
			{ name: 'Edit report', nodes: [TRIGGER], connections: {} },
			project,
		);
		const wfRemoved = await createActiveWorkflow(
			{ name: 'Remove report', nodes: [TRIGGER], connections: {} },
			project,
		);
		const wfAdded = await createActiveWorkflow(
			{ name: 'Add report', nodes: [TRIGGER], connections: {} },
			project,
		);

		const created = await createDraftServer({
			name: 'Sales tools',
			slug: 'sales-tools',
			description: 'Old instructions',
		});
		const addedTools = (
			await testServer
				.authAgentFor(editor)
				.post(`${serverPath(created.id)}/tools`)
				.send({ workflowIds: [wfKept.id, wfEdited.id, wfRemoved.id] })
				.expect(200)
		).body.data as Array<{ id: string; toolName: string }>;
		const editedTool = addedTools.find((t) => t.toolName === 'edit_report')!;
		const removedTool = addedTools.find((t) => t.toolName === 'remove_report')!;

		const firstDetail = (
			await testServer.authAgentFor(editor).get(serverPath(created.id)).expect(200)
		).body.data as McpServerDetailResponse;
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: firstDetail.draftVersionId, name: 'v1' })
			.expect(200);

		// Make changes to draft: rename server, change URL & description, edit one tool, remove one, add one.
		await testServer
			.authAgentFor(editor)
			.patch(serverPath(created.id))
			.send({ name: 'Revenue tools', slug: 'revenue-tools', description: 'New instructions' })
			.expect(200);
		await testServer
			.authAgentFor(editor)
			.patch(`${serverPath(created.id)}/tools/${editedTool.id}`)
			.send({ toolName: 'quarterly_report', description: 'Updated copy' })
			.expect(200);
		await testServer
			.authAgentFor(editor)
			.delete(`${serverPath(created.id)}/tools/${removedTool.id}`)
			.expect(200);
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/tools`)
			.send({ workflowIds: [wfAdded.id] })
			.expect(200);

		// Published server URL still uses old slug until publish!
		await testServer.restlessAgent
			.get('/.well-known/oauth-protected-resource/mcp-servers/sales-tools')
			.expect(200);
		await testServer.restlessAgent
			.get('/.well-known/oauth-protected-resource/mcp-servers/revenue-tools')
			.expect(404);

		// Build tab detail shows pencil markers only on added and changed tools.
		const draftDetail = (
			await testServer.authAgentFor(editor).get(serverPath(created.id)).expect(200)
		).body.data as McpServerDetailResponse;
		expect(draftDetail).toMatchObject({
			status: 'published',
			hasPendingChanges: true,
			publishedVersionNumber: 1,
		});
		expect(draftDetail.tools.map((t) => [t.toolName, t.unpublishedChange ?? null])).toEqual([
			['keep_report', null],
			['quarterly_report', 'changed'],
			['add_report', 'added'],
		]);

		// Changeset captures every change accurately.
		const changeset = (
			await testServer
				.authAgentFor(editor)
				.get(`${serverPath(created.id)}/changeset`)
				.expect(200)
		).body.data as McpServerChangeset;
		expect(changeset).toMatchObject({
			isFirstPublish: false,
			nextVersionNumber: 2,
			hasChanges: true,
			name: { before: 'Sales tools', after: 'Revenue tools' },
			slug: { before: 'sales-tools', after: 'revenue-tools' },
			description: { before: 'Old instructions', after: 'New instructions' },
			blockers: [],
		});
		expect(changeset.capabilities.workflow).toEqual([
			{
				id: editedTool.id,
				kind: 'workflow',
				change: 'changed',
				toolName: 'quarterly_report',
				previousToolName: 'edit_report',
			},
			expect.objectContaining({
				kind: 'workflow',
				change: 'added',
				toolName: 'add_report',
				previousToolName: null,
			}),
			{
				id: removedTool.id,
				kind: 'workflow',
				change: 'removed',
				toolName: 'remove_report',
				previousToolName: null,
			},
		]);

		// Seed a connection on the old URL to verify URL change ends published connections on publish.
		const oauthClient = await Container.get(DataSource)
			.getRepository(OAuthClient)
			.save({
				id: uuidv7(),
				name: 'Cursor',
				redirectUris: ['https://cursor.sh/callback'],
				grantTypes: ['authorization_code'],
				tokenEndpointAuthMethod: 'none',
			});
		await createMcpServerConnection({
			serverId: created.id,
			userId: editor.id,
			oauthClientId: oauthClient.id,
			clientName: 'Cursor',
		});

		// Publish v2.
		const v2 = (
			await testServer
				.authAgentFor(editor)
				.post(`${serverPath(created.id)}/publish`)
				.send({ draftVersionId: changeset.draftVersionId, name: 'Rename and add report' })
				.expect(200)
		).body.data as McpServerResponse;
		expect(v2).toMatchObject({
			status: 'published',
			hasPendingChanges: false,
			publishedVersionNumber: 2,
		});

		// Published URL moved to the new slug and ended connections on the old URL.
		await testServer.restlessAgent
			.get('/.well-known/oauth-protected-resource/mcp-servers/revenue-tools')
			.expect(200);
		await testServer.restlessAgent
			.get('/.well-known/oauth-protected-resource/mcp-servers/sales-tools')
			.expect(404);
		expect(await findMcpServerConnections(created.id)).toEqual([]);
	});

	it('answers 409 with the new changeset when the draft moved after the dialog opened, or was already published', async () => {
		const created = await createDraftServer({ name: 'Sales tools', slug: 'sales-tools' });
		const staleDraftId = created.draftVersionId;

		// Another editor changes the draft.
		const patched = (
			await testServer
				.authAgentFor(admin)
				.patch(serverPath(created.id))
				.send({ description: 'Updated by admin' })
				.expect(200)
		).body.data as McpServerResponse;

		// Publish with the stale draft version id answers 409 and includes the fresh changeset.
		const staleRes = await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: staleDraftId, name: 'Stale publish' })
			.expect(409);

		expect(staleRes.body.meta).toMatchObject({
			reason: 'draft_changed',
			changeset: {
				draftVersionId: patched.draftVersionId,
				description: { before: null, after: 'Updated by admin' },
			},
		});

		// Publishing with the latest draft id succeeds as v1.
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: patched.draftVersionId, name: 'Fresh publish' })
			.expect(200);

		// A duplicate publish of the same already-published draft answers 409 with hasChanges: false.
		const duplicateRes = await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: patched.draftVersionId, name: 'Duplicate publish' })
			.expect(409);
		expect(duplicateRes.body.meta).toMatchObject({
			reason: 'draft_changed',
			changeset: {
				draftVersionId: patched.draftVersionId,
				hasChanges: false,
			},
		});
	});

	it('answers 422 with blockers when a draft workflow or agent is unpublished or uncallable', async () => {
		const unpublishedWf = await createWorkflow(
			{ name: 'Draft invoice', active: false, nodes: [TRIGGER], connections: {} },
			project,
		);
		const brokenWf = await createActiveWorkflow(
			{ name: 'Manual only', nodes: [MANUAL_TRIGGER], connections: {} },
			project,
		);
		const unpublishedAgent = await createAgent({
			name: 'Draft helper',
			projectId: project.id,
			integrations: [],
		});

		const created = await createDraftServer({ name: 'Support desk', slug: 'support-desk' });
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/tools`)
			.send({ workflowIds: [unpublishedWf.id] })
			.expect(200);
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/agent-tools`)
			.send({ agentId: unpublishedAgent.id })
			.expect(200);

		// Also verify an uncallable workflow (no supported trigger) blocks publish.
		await createMcpServerTool({
			serverId: created.id,
			kind: 'workflow',
			targetId: brokenWf.id,
			toolName: 'manual_only',
			description: 'Has only a manual trigger',
			position: 10,
		});

		const changeset = (
			await testServer
				.authAgentFor(editor)
				.get(`${serverPath(created.id)}/changeset`)
				.expect(200)
		).body.data as McpServerChangeset;
		expect(changeset.blockers).toEqual([
			expect.objectContaining({
				kind: 'workflow',
				targetId: unpublishedWf.id,
				sourceName: 'Draft invoice',
				reason: 'not_published',
			}),
			expect.objectContaining({
				kind: 'agent',
				targetId: unpublishedAgent.id,
				sourceName: 'Draft helper',
				reason: 'not_published',
			}),
			expect.objectContaining({
				kind: 'workflow',
				targetId: brokenWf.id,
				sourceName: 'Manual only',
				reason: 'missing_trigger',
			}),
		]);

		const blockedRes = await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: changeset.draftVersionId, name: 'Try blocked' })
			.expect(422);

		expect(blockedRes.body.meta).toMatchObject({
			reason: 'blocked',
			blockers: expect.arrayContaining([
				expect.objectContaining({ targetId: unpublishedWf.id, reason: 'not_published' }),
				expect.objectContaining({ targetId: unpublishedAgent.id, reason: 'not_published' }),
				expect.objectContaining({ targetId: brokenWf.id, reason: 'missing_trigger' }),
			]),
		});

		// Server stays unpublished.
		const row = await findMcpServer(created.id);
		expect(row?.publishedVersionId).toBeNull();
	});

	it('enforces mcpServer:read on changeset and mcpServer:publish on publish, including custom roles and personal space policy', async () => {
		const created = await createDraftServer({ name: 'Scoped server', slug: 'scoped-server' });

		// Viewer can read changeset, cannot publish. Chat user gets 403 on both.
		await testServer
			.authAgentFor(viewer)
			.get(`${serverPath(created.id)}/changeset`)
			.expect(200);
		await testServer
			.authAgentFor(chatUser)
			.get(`${serverPath(created.id)}/changeset`)
			.expect(403);
		await testServer
			.authAgentFor(viewer)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: created.draftVersionId, name: 'Viewer try' })
			.expect(403);
		await testServer
			.authAgentFor(chatUser)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: created.draftVersionId, name: 'Chat user try' })
			.expect(403);

		// Custom role with update and read, but NO publish scope, can edit but cannot publish.
		const editOnlyRole = await createCustomRoleWithScopeSlugs(
			['mcpServer:read', 'mcpServer:update'],
			{ roleType: 'project' },
		);
		const editOnlyUser = await createMember();
		await linkUserToProject(editOnlyUser, project, editOnlyRole.slug as never);

		const edited = (
			await testServer
				.authAgentFor(editOnlyUser)
				.patch(serverPath(created.id))
				.send({ description: 'Edited by custom role' })
				.expect(200)
		).body.data as McpServerResponse;

		await testServer
			.authAgentFor(editOnlyUser)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: edited.draftVersionId, name: 'No publish scope' })
			.expect(403);

		// Project admin CAN publish.
		await testServer
			.authAgentFor(admin)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: edited.draftVersionId, name: 'Admin publish' })
			.expect(200);

		// Personal space publishing policy removes mcpServer:publish in personal projects.
		const personalMember = await createMember();
		const personalProject = await getPersonalProject(personalMember);
		const personalServer = await createMcpServer({
			projectId: personalProject.id,
			createdById: personalMember.id,
			name: 'Personal tools',
			slug: 'personal-tools',
			published: false,
		});

		const securitySettings = Container.get(SecuritySettingsService);
		try {
			await securitySettings.updateSecuritySettings({ personalSpacePublishing: false }, owner);
			await testServer
				.authAgentFor(personalMember)
				.post(`${serverPath(personalServer.id, personalProject.id)}/publish`)
				.send({ draftVersionId: personalServer.draftVersionId, name: 'Personal blocked' })
				.expect(403);

			await securitySettings.updateSecuritySettings({ personalSpacePublishing: true }, owner);
			await testServer
				.authAgentFor(personalMember)
				.post(`${serverPath(personalServer.id, personalProject.id)}/publish`)
				.send({ draftVersionId: personalServer.draftVersionId, name: 'Personal allowed' })
				.expect(200);
		} finally {
			await securitySettings.updateSecuritySettings({ personalSpacePublishing: true }, owner);
		}
	});

	it('answers 404 when the feature flag is off', async () => {
		const created = await createDraftServer({ name: 'Flagged server', slug: 'flagged-server' });
		setFlag(false);

		await testServer
			.authAgentFor(editor)
			.get(`${serverPath(created.id)}/changeset`)
			.expect(404);
		await testServer
			.authAgentFor(editor)
			.post(`${serverPath(created.id)}/publish`)
			.send({ draftVersionId: created.draftVersionId, name: 'v1' })
			.expect(404);
	});
});
