import { MCP_SERVER_ACTION_SCOPES, PublishMcpServerDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, Post, ProjectScope, RestController } from '@n8n/decorators';

import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerPublishService } from '../services/mcp-server-publish.service';

type ServerRequest = AuthenticatedRequest<{ projectId: string; serverId: string }>;

/**
 * Draft changeset and publish routes for custom MCP servers. Reading the changeset needs `read`;
 * publishing needs `mcpServer:publish`.
 */
@RestController('/projects/:projectId/mcp-servers/:serverId')
export class McpServerPublishController {
	constructor(
		private readonly publishService: McpServerPublishService,
		private readonly gate: CustomMcpServersGate,
	) {}

	@Get('/changeset')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.changeset)
	async getChangeset(req: ServerRequest) {
		await this.gate.assertEnabled();
		return await this.publishService.getChangeset(req.params.projectId, req.params.serverId);
	}

	@Post('/publish')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.publish)
	async publish(req: ServerRequest, _res: unknown, @Body dto: PublishMcpServerDto) {
		await this.gate.assertEnabled();
		return await this.publishService.publish(req.params.projectId, req.params.serverId, dto, {
			userId: req.user.id,
			source: 'ui',
		});
	}
}
