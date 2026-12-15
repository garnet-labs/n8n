import {
	mcpServerSchema,
	type McpServerChangeset,
	type McpServerPublishBlocker,
	type McpServerResponse,
	type McpServerToolBrokenReason,
	type McpServerWorkflowUnavailableReason,
	type PublishMcpServerDto,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerVersionRepository } from '../database/repositories/mcp-server-version.repository';
import {
	McpServerRepository,
	type McpServerRecord,
} from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerPublishBlockedError } from '../errors/mcp-server-publish-blocked.error';
import { McpServerPublishStaleError } from '../errors/mcp-server-publish-stale.error';
import { AgentToolPort, type AgentToolRefusal } from '../ports/agent-tool.port';
import { RefreshTokenPort } from '../ports/refresh-token.port';
import { SkillPort } from '../ports/skill.port';
import { WorkflowToolPort, type WorkflowToolRefusal } from '../ports/workflow-tool.port';
import { classifyMcpServerBuilderError } from '../utils/mcp-server-builder-error';
import { countCapabilityChanges, diffMcpServerTools } from '../utils/mcp-server-changeset';
import type { McpServerActor } from '../utils/mcp-server-events';
import { invalidFixedInputs, readInputSettings } from '../utils/mcp-server-tool-data';
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';
import { toMcpServerResponse } from './mcp-servers.service';

const CHECK_BATCH_SIZE = 10;

export type McpServerPublishDependency = {
	kind: 'workflow' | 'agent' | 'skill';
	targetId: string;
	versionId: string;
};

const WORKFLOW_REFUSALS: Record<WorkflowToolRefusal, McpServerWorkflowUnavailableReason | null> = {
	not_found: null,
	moved: null,
	not_published: 'not_published',
	no_supported_trigger: 'missing_trigger',
	incompatible_nodes: 'incompatible_nodes',
	not_callable: 'caller_policy',
};

function toWorkflowBrokenReason(refusal: WorkflowToolRefusal): McpServerToolBrokenReason {
	if (refusal === 'moved') return 'moved';
	return WORKFLOW_REFUSALS[refusal] ?? 'deleted';
}

function toAgentBrokenReason(refusal: AgentToolRefusal): McpServerToolBrokenReason {
	return refusal === 'not_found' ? 'deleted' : refusal;
}

function isServerId(serverId: string): boolean {
	return mcpServerSchema.shape.id.safeParse(serverId).success;
}

/**
 * Computes the changeset of a custom MCP server draft against its published version and publishes
 * the draft as the next version.
 */
@Service()
export class McpServerPublishService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly versions: McpServerVersionRepository,
		private readonly tools: McpServerToolRepository,
		private readonly connections: McpServerConnectionRepository,
		private readonly blocks: McpServerBlockRepository,
		private readonly workflows: WorkflowToolPort,
		private readonly agents: AgentToolPort,
		private readonly skills: SkillPort,
		private readonly resources: McpServerProtectedResource,
		private readonly refreshTokens: RefreshTokenPort,
		private readonly events: EventService,
		private readonly txRunner: TransactionRunner,
	) {}

	/** Compares the current draft with the published version, and lists every publish blocker. */
	async getChangeset(projectId: string, serverId: string): Promise<McpServerChangeset> {
		const server = isServerId(serverId)
			? await this.servers.findInProject(projectId, serverId)
			: null;
		if (!server) throw new McpServerNotFoundError();
		return await this.buildChangeset(projectId, server);
	}

	/**
	 * Publishes the draft version that the dialog showed, gives it the next version number, stores
	 * the version name and description as its label, records the live dependency versions, and
	 * moves the published pointer. Refuses with 409 and the new changeset if the draft moved, and
	 * with 422 and the blockers if a workflow or agent of the draft cannot run.
	 */
	async publish(
		projectId: string,
		serverId: string,
		dto: PublishMcpServerDto,
		actor: McpServerActor,
	): Promise<McpServerResponse> {
		try {
			if (!isServerId(serverId)) throw new McpServerNotFoundError();
			const outcome = await this.txRunner.run({}, async (ctx) => {
				const row = await this.servers.lockInProject(projectId, serverId, ctx);
				if (!row) throw new McpServerNotFoundError();
				const current = await this.servers.findInProject(projectId, serverId, ctx);
				if (!current) throw new McpServerNotFoundError();

				if (
					dto.draftVersionId !== current.draftVersionId ||
					current.publishedVersionId === dto.draftVersionId
				) {
					throw new McpServerPublishStaleError(await this.buildChangeset(projectId, current, ctx));
				}

				const changeset = await this.buildChangeset(projectId, current, ctx);
				if (changeset.blockers.length > 0) {
					throw new McpServerPublishBlockedError(changeset.blockers);
				}

				const draftVersion = await this.versions.findInServer(
					serverId,
					current.draftVersionId,
					ctx,
				);
				if (!draftVersion) {
					throw new UnexpectedError('MCP server draft version not found', {
						extra: { serverId, draftVersionId: current.draftVersionId },
					});
				}
				const previousPublished = current.publishedVersionId
					? await this.versions.findInServer(serverId, current.publishedVersionId, ctx)
					: null;
				const draftTools = await this.tools.listByVersion(draftVersion.id, ctx);

				// The conditional fence guarantees only one main can publish this draft.
				if (!(await this.servers.publishDraft(serverId, draftVersion, ctx))) {
					const latest = await this.servers.findInProject(projectId, serverId, ctx);
					if (!latest) throw new McpServerNotFoundError();
					throw new McpServerPublishStaleError(await this.buildChangeset(projectId, latest, ctx));
				}

				const slugChanged =
					previousPublished !== null && previousPublished.slug !== draftVersion.slug;
				let endedConnectionCount = 0;
				if (slugChanged) {
					endedConnectionCount = await this.endPublishedConnections(
						serverId,
						previousPublished.slug,
						draftVersion.slug,
						ctx,
					);
				}

				const labelDescription = dto.description.length > 0 ? dto.description : null;
				const versionNumber = await this.versions.assignNextNumber(serverId, draftVersion.id, ctx, {
					name: dto.name,
					description: labelDescription,
				});
				const dependencies = await this.readDependencies(projectId, draftTools);
				await this.versions.insertPublishEvent(
					{
						serverId,
						versionId: draftVersion.id,
						event: 'published',
						userId: actor.userId,
						dependencies,
					},
					ctx,
				);

				const updated = await this.servers.findInProject(projectId, serverId, ctx);
				if (!updated) throw new McpServerNotFoundError();

				return {
					server: updated,
					versionId: draftVersion.id,
					versionNumber,
					capabilityCount: draftTools.length,
					changedCapabilityCount: countCapabilityChanges(changeset.capabilities),
					isFirstPublish: changeset.isFirstPublish,
					slugChanged,
					endedConnectionCount,
				};
			});

			this.events.emit('mcp-server-published', {
				...actor,
				serverId: outcome.server.id,
				projectId,
				versionId: outcome.versionId,
				versionNumber: outcome.versionNumber,
				capabilityCount: outcome.capabilityCount,
				changedCapabilityCount: outcome.changedCapabilityCount,
				isFirstPublish: outcome.isFirstPublish,
			});
			if (outcome.slugChanged) {
				this.events.emit('mcp-server-url-changed', {
					...actor,
					serverId: outcome.server.id,
					connectionCount: outcome.endedConnectionCount,
				});
			}

			return await this.toResponseWithProject(outcome.server);
		} catch (error) {
			const { errorReason, errorName } = classifyMcpServerBuilderError(error);
			this.events.emit('mcp-server-builder-action-failed', {
				...actor,
				action: 'publish_server',
				errorReason,
				errorName,
				...(isServerId(serverId) && { serverId }),
			});
			throw error;
		}
	}

	private async buildChangeset(
		projectId: string,
		server: McpServerRecord,
		ctx: OperationContext = {},
	): Promise<McpServerChangeset> {
		const [draftVersion, publishedVersion, draftTools, nextVersionNumber] = await Promise.all([
			this.versions.findInServer(server.id, server.draftVersionId, ctx),
			server.publishedVersionId
				? this.versions.findInServer(server.id, server.publishedVersionId, ctx)
				: Promise.resolve(null),
			this.tools.listByVersion(server.draftVersionId, ctx),
			this.versions.nextNumber(server.id, ctx),
		]);
		if (!draftVersion) {
			throw new UnexpectedError('MCP server draft version not found', {
				extra: { serverId: server.id, draftVersionId: server.draftVersionId },
			});
		}

		const publishedTools =
			publishedVersion === null
				? null
				: publishedVersion.id === draftVersion.id
					? draftTools
					: await this.tools.listByVersion(publishedVersion.id, ctx);

		const allTools = publishedTools ? [...draftTools, ...publishedTools] : draftTools;
		const skillIds = [
			...new Set(
				allTools.flatMap((tool) => (tool.kind === 'skill' && tool.targetId ? [tool.targetId] : [])),
			),
		];
		const [skillChecks, blockers] = await Promise.all([
			skillIds.length > 0 ? this.skills.check(projectId, skillIds) : Promise.resolve(new Map()),
			this.findBlockers(projectId, draftTools),
		]);

		const capabilities = diffMcpServerTools(draftTools, publishedTools, (skillId) => {
			const check = skillChecks.get(skillId);
			return check?.available ? check.name : undefined;
		});

		return {
			draftVersionId: draftVersion.id,
			isFirstPublish: publishedVersion === null,
			nextVersionNumber,
			hasChanges: publishedVersion === null || draftVersion.id !== publishedVersion.id,
			name: { before: publishedVersion?.name ?? null, after: draftVersion.name },
			slug: { before: publishedVersion?.slug ?? null, after: draftVersion.slug },
			description: {
				before: publishedVersion?.description ?? null,
				after: draftVersion.description,
			},
			capabilities,
			blockers,
		};
	}

	/** Every workflow or agent in the draft that is not published or cannot be called. */
	private async findBlockers(
		projectId: string,
		draftTools: McpServerTool[],
	): Promise<McpServerPublishBlocker[]> {
		const checkable = draftTools.filter(
			(tool): tool is McpServerTool & { kind: 'workflow' | 'agent' } =>
				tool.kind === 'workflow' || tool.kind === 'agent',
		);
		const blockers: McpServerPublishBlocker[] = [];

		for (let i = 0; i < checkable.length; i += CHECK_BATCH_SIZE) {
			const batch = checkable.slice(i, i + CHECK_BATCH_SIZE);
			const checked = await Promise.all(
				batch.map(async (tool) => await this.checkBlocker(projectId, tool)),
			);
			for (const blocker of checked) {
				if (blocker) blockers.push(blocker);
			}
		}

		const workflowIds = [
			...new Set(
				blockers.flatMap((b) => (b.kind === 'workflow' && b.targetId ? [b.targetId] : [])),
			),
		];
		if (workflowIds.length > 0) {
			const workflows = await this.workflows.list(projectId, workflowIds);
			const nameById = new Map(workflows.map((wf) => [wf.workflowId, wf.name]));
			for (const blocker of blockers) {
				if (blocker.kind === 'workflow' && blocker.targetId) {
					blocker.sourceName = nameById.get(blocker.targetId) ?? null;
				}
			}
		}

		return blockers;
	}

	private async checkBlocker(
		projectId: string,
		tool: McpServerTool & { kind: 'workflow' | 'agent' },
	): Promise<McpServerPublishBlocker | null> {
		if (!tool.targetId) {
			return {
				toolId: tool.key,
				kind: tool.kind,
				targetId: null,
				toolName: tool.toolName,
				sourceName: null,
				reason: 'deleted',
			};
		}

		if (tool.kind === 'workflow') {
			const reason = await this.workflowBrokenReason(projectId, tool, tool.targetId);
			if (!reason) return null;
			return {
				toolId: tool.key,
				kind: 'workflow',
				targetId: tool.targetId,
				toolName: tool.toolName,
				sourceName: null,
				reason,
			};
		}

		const described = await this.agents.describe(projectId, tool.targetId, { allowDraft: true });
		if (!described.callable) {
			return {
				toolId: tool.key,
				kind: 'agent',
				targetId: tool.targetId,
				toolName: tool.toolName,
				sourceName: null,
				reason: toAgentBrokenReason(described.reason),
			};
		}
		if (!described.reason) return null;
		return {
			toolId: tool.key,
			kind: 'agent',
			targetId: tool.targetId,
			toolName: tool.toolName,
			sourceName: described.name,
			reason: described.reason,
		};
	}

	private async workflowBrokenReason(
		projectId: string,
		tool: McpServerTool,
		workflowId: string,
	): Promise<McpServerToolBrokenReason | null> {
		const settings = readInputSettings(tool.toolData);
		const hasFixedInput = [...settings.values()].some((setting) => setting.mode === 'fixed');
		if (!hasFixedInput) {
			const check = await this.workflows.check(projectId, workflowId);
			return check.callable ? null : toWorkflowBrokenReason(check.reason);
		}
		const described = await this.workflows.describe(projectId, workflowId);
		if (!described.callable) return toWorkflowBrokenReason(described.reason);
		return invalidFixedInputs(described.inputSchema, settings).length > 0
			? 'invalid_fixed_value'
			: null;
	}

	private async readDependencies(
		projectId: string,
		draftTools: McpServerTool[],
	): Promise<McpServerPublishDependency[]> {
		const workflowIds = [
			...new Set(
				draftTools.flatMap((t) => (t.kind === 'workflow' && t.targetId ? [t.targetId] : [])),
			),
		];
		const agentIds = [
			...new Set(draftTools.flatMap((t) => (t.kind === 'agent' && t.targetId ? [t.targetId] : []))),
		];
		const skillIds = [
			...new Set(draftTools.flatMap((t) => (t.kind === 'skill' && t.targetId ? [t.targetId] : []))),
		];

		const [workflowVersions, agentVersions, skillVersions] = await Promise.all([
			workflowIds.length > 0
				? this.workflows.liveVersions(projectId, workflowIds)
				: Promise.resolve(new Map<string, string>()),
			agentIds.length > 0
				? this.agents.liveVersions(projectId, agentIds)
				: Promise.resolve(new Map<string, string>()),
			skillIds.length > 0
				? this.skills.liveVersions(projectId, skillIds)
				: Promise.resolve(new Map<string, string>()),
		]);

		const dependencies: McpServerPublishDependency[] = [];
		for (const [targetId, versionId] of workflowVersions) {
			dependencies.push({ kind: 'workflow', targetId, versionId });
		}
		for (const [targetId, versionId] of agentVersions) {
			dependencies.push({ kind: 'agent', targetId, versionId });
		}
		for (const [targetId, versionId] of skillVersions) {
			dependencies.push({ kind: 'skill', targetId, versionId });
		}
		return dependencies;
	}

	private async endPublishedConnections(
		serverId: string,
		oldSlug: string,
		newSlug: string,
		ctx: OperationContext,
	): Promise<number> {
		const [connections, blocks] = await Promise.all([
			this.connections.listByServer(serverId, ctx),
			this.blocks.listByServer(serverId, ctx),
		]);
		const blocked = new Set(blocks.map((block) => block.userId));
		const activeCount = connections.filter((c) => !blocked.has(c.userId)).length;
		await this.connections.deleteForServer(serverId, ctx);
		await this.refreshTokens.deleteForResource(this.resources.serverUrl({ slug: oldSlug }), ctx);
		await this.refreshTokens.deleteForResource(this.resources.serverUrl({ slug: newSlug }), ctx);
		return activeCount;
	}

	private async toResponseWithProject(server: McpServerRecord): Promise<McpServerResponse> {
		const [row] = await this.servers.withProjects([server]);
		if (!row) {
			throw new UnexpectedError('MCP server has no project', { extra: { serverId: server.id } });
		}
		return toMcpServerResponse(row.server, row.project);
	}
}
