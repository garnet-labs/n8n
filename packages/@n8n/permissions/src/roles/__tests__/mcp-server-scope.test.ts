import { PERSONAL_SPACE_PUBLISHING_SETTING, RESOURCES } from '@/constants.ee';
import {
	GLOBAL_CUSTOM_ROLE_SCOPE_GROUPS,
	PROJECT_CUSTOM_ROLE_OPERATIONS,
} from '@/roles/custom-role-scopes.ee';
import { GLOBAL_SCOPE_MAP, PROJECT_SCOPE_MAP } from '@/roles/role-maps.ee';
import { scopeInformation } from '@/scope-information';

const personalProjectScopes = [
	'mcpServer:create',
	'mcpServer:read',
	'mcpServer:update',
	'mcpServer:delete',
	'mcpServer:list',
	'mcpServer:connect',
];

const projectScopes = [...personalProjectScopes, 'mcpServer:publish'];

const allScopes = [...projectScopes, 'mcpServer:manage'];

const mcpServerScopesOf = (scopes: string[]) =>
	scopes.filter((scope) => scope.startsWith('mcpServer:')).sort();

/** Custom MCP servers: builders manage servers in a project, and members connect AI clients. */
describe('mcpServer scopes', () => {
	it('offer the default operations, connect, publish, and manage', () => {
		expect([...RESOURCES.mcpServer].sort()).toEqual(
			['connect', 'create', 'delete', 'list', 'manage', 'publish', 'read', 'update'].sort(),
		);
	});

	it.each(['project:admin', 'project:editor'] as const)(
		'are granted in full to %s without the global manage scope',
		(role) => {
			expect(mcpServerScopesOf(PROJECT_SCOPE_MAP[role])).toEqual([...projectScopes].sort());
		},
	);

	it('gate mcpServer:publish in personal projects through the personal space publishing policy', () => {
		expect(mcpServerScopesOf(PROJECT_SCOPE_MAP['project:personalOwner'])).toEqual(
			[...personalProjectScopes].sort(),
		);
		expect(PERSONAL_SPACE_PUBLISHING_SETTING.scopes).toContain('mcpServer:publish');
	});

	it('let project viewers read, list, and connect', () => {
		expect(mcpServerScopesOf(PROJECT_SCOPE_MAP['project:viewer'])).toEqual(
			['mcpServer:connect', 'mcpServer:list', 'mcpServer:read'].sort(),
		);
	});

	it('let project chat users only connect', () => {
		expect(mcpServerScopesOf(PROJECT_SCOPE_MAP['project:chatUser'])).toEqual(['mcpServer:connect']);
	});

	it.each(['global:owner', 'global:admin'] as const)('are granted in full to %s', (role) => {
		expect(mcpServerScopesOf(GLOBAL_SCOPE_MAP[role])).toEqual([...allScopes].sort());
	});

	it.each(['global:member', 'global:chatUser'] as const)(
		'are withheld from %s, who get them from a project role',
		(role) => {
			expect(mcpServerScopesOf(GLOBAL_SCOPE_MAP[role])).toEqual([]);
		},
	);

	it('show in the custom role editors with labels', () => {
		expect([...PROJECT_CUSTOM_ROLE_OPERATIONS.mcpServer].sort()).toEqual(
			['connect', 'create', 'delete', 'list', 'publish', 'read', 'update'].sort(),
		);
		expect(GLOBAL_CUSTOM_ROLE_SCOPE_GROUPS.mcpServer).toEqual({
			View: ['mcpServer:list', 'mcpServer:read'],
			Manage: [
				'mcpServer:list',
				'mcpServer:read',
				'mcpServer:create',
				'mcpServer:update',
				'mcpServer:publish',
				'mcpServer:delete',
			],
		});
		expect(GLOBAL_CUSTOM_ROLE_SCOPE_GROUPS.settings.Manage).toContain('mcpServer:manage');
		for (const scope of allScopes) {
			expect(scopeInformation[scope as keyof typeof scopeInformation]?.displayName).toEqual(
				expect.any(String),
			);
		}
	});
});
