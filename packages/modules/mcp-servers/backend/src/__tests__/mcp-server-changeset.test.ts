import {
	canonicalJsonEqual,
	countCapabilityChanges,
	diffMcpServerTools,
	isMcpServerToolChanged,
	unpublishedChangesByToolKey,
	type ComparableMcpServerTool,
} from '../utils/mcp-server-changeset';

const KEY_A = '0190a8d6-4a2e-7000-8000-0000000000a1';
const KEY_B = '0190a8d6-4a2e-7000-8000-0000000000a2';
const KEY_C = '0190a8d6-4a2e-7000-8000-0000000000a3';
const KEY_D = '0190a8d6-4a2e-7000-8000-0000000000a4';

function tool(overrides: Partial<ComparableMcpServerTool> = {}): ComparableMcpServerTool {
	return {
		key: KEY_A,
		kind: 'workflow',
		targetId: 'wf-1',
		toolName: 'run_report',
		description: 'Runs the sales report',
		toolData: null,
		...overrides,
	};
}

describe('canonicalJsonEqual', () => {
	it.each([
		[
			'equal objects with reordered keys (Postgres JSONB)',
			{ b: 2, a: { y: true, x: [1, 2] } },
			{ a: { x: [1, 2], y: true }, b: 2 },
			true,
		],
		['ignores undefined object properties', { a: 1, b: undefined }, { a: 1 }, true],
		['detects differing values', { a: 1 }, { a: 2 }, false],
		['detects array order differences', [1, 2], [2, 1], false],
		['null vs object', null, {}, false],
	])('%s', (_label, left, right, expected) => {
		expect(canonicalJsonEqual(left, right)).toBe(expected);
	});
});

describe('isMcpServerToolChanged', () => {
	it.each([
		['identical workflow tool', tool(), tool(), false],
		[
			'workflow tool with null vs empty inputs object',
			tool({ toolData: { inputs: {} } }),
			tool({ toolData: null }),
			false,
		],
		[
			'workflow tool with reordered input keys',
			tool({
				toolData: {
					inputs: {
						b: { mode: 'fixed', value: 2 },
						a: { mode: 'ai', description: 'Email', required: true },
					},
				},
			}),
			tool({
				toolData: {
					inputs: {
						a: { required: true, description: 'Email', mode: 'ai' },
						b: { value: 2, mode: 'fixed' },
					},
				},
			}),
			false,
		],
		['renamed workflow tool', tool({ toolName: 'get_report' }), tool(), true],
		['edited description', tool({ description: 'New copy' }), tool(), true],
		['changed target', tool({ targetId: 'wf-2' }), tool(), true],
		[
			'changed input settings',
			tool({
				toolData: { inputs: { email: { mode: 'ai', description: 'Work email', required: true } } },
			}),
			tool({
				toolData: { inputs: { email: { mode: 'ai', description: 'Work email', required: false } } },
			}),
			true,
		],
		[
			'skill with same targetId ignores stored text',
			tool({ kind: 'skill', targetId: 'skill-1', toolName: 'skill:skill-1', description: 'New' }),
			tool({ kind: 'skill', targetId: 'skill-1', toolName: 'skill:skill-1', description: 'Old' }),
			false,
		],
		[
			'node tool with changed parameter',
			tool({
				kind: 'node',
				targetId: null,
				toolData: {
					node: {
						name: 'Slack',
						nodeType: 'n8n-nodes-base.slackTool',
						typeVersion: 2,
						nodeParameters: { channel: '#general' },
					},
				},
			}),
			tool({
				kind: 'node',
				targetId: null,
				toolData: {
					node: {
						name: 'Slack',
						nodeType: 'n8n-nodes-base.slackTool',
						typeVersion: 2,
						nodeParameters: { channel: '#sales' },
					},
				},
			}),
			true,
		],
	])('%s', (_label, draft, published, expected) => {
		expect(isMcpServerToolChanged(draft, published)).toBe(expected);
	});
});

describe('diffMcpServerTools', () => {
	it('marks every capability as added on the first publish and resolves skill display names', () => {
		const draft = [
			tool({ key: KEY_A, kind: 'workflow', toolName: 'run_report' }),
			tool({
				key: KEY_B,
				kind: 'skill',
				targetId: 'skill-1',
				toolName: 'skill:skill-1',
				toolData: { name: 'Stored name' },
			}),
		];

		const diff = diffMcpServerTools(draft, null, (id) =>
			id === 'skill-1' ? 'Brand voice' : undefined,
		);

		expect(diff).toEqual({
			node: [],
			skill: [
				{
					id: KEY_B,
					kind: 'skill',
					change: 'added',
					toolName: 'Brand voice',
					previousToolName: null,
				},
			],
			workflow: [
				{
					id: KEY_A,
					kind: 'workflow',
					change: 'added',
					toolName: 'run_report',
					previousToolName: null,
				},
			],
			agent: [],
		});
		expect(countCapabilityChanges(diff)).toBe(2);
	});

	it('classifies added, changed (with previousToolName on rename), removed, and omits unchanged by stable key', () => {
		const published = [
			tool({ key: KEY_A, kind: 'workflow', toolName: 'unchanged_tool' }),
			tool({ key: KEY_B, kind: 'workflow', toolName: 'old_name', description: 'Same' }),
			tool({ key: KEY_C, kind: 'agent', targetId: 'agent-1', toolName: 'removed_agent' }),
		];
		const draft = [
			tool({ key: KEY_A, kind: 'workflow', toolName: 'unchanged_tool' }),
			tool({ key: KEY_B, kind: 'workflow', toolName: 'new_name', description: 'Same' }),
			tool({ key: KEY_D, kind: 'node', targetId: null, toolName: 'post_to_slack' }),
		];

		const diff = diffMcpServerTools(draft, published);

		expect(diff).toEqual({
			node: [
				{
					id: KEY_D,
					kind: 'node',
					change: 'added',
					toolName: 'post_to_slack',
					previousToolName: null,
				},
			],
			skill: [],
			workflow: [
				{
					id: KEY_B,
					kind: 'workflow',
					change: 'changed',
					toolName: 'new_name',
					previousToolName: 'old_name',
				},
			],
			agent: [
				{
					id: KEY_C,
					kind: 'agent',
					change: 'removed',
					toolName: 'removed_agent',
					previousToolName: null,
				},
			],
		});
		expect(countCapabilityChanges(diff)).toBe(3);
	});
});

describe('unpublishedChangesByToolKey', () => {
	it('marks only added and changed draft tools, leaving unchanged tools absent', () => {
		const published = [
			tool({ key: KEY_A, toolName: 'same_tool' }),
			tool({ key: KEY_B, toolName: 'edited_tool', description: 'Before' }),
		];
		const draft = [
			tool({ key: KEY_A, toolName: 'same_tool' }),
			tool({ key: KEY_B, toolName: 'edited_tool', description: 'After' }),
			tool({ key: KEY_C, toolName: 'brand_new' }),
		];

		const map = unpublishedChangesByToolKey(draft, published);

		expect([...map.entries()]).toEqual([
			[KEY_B, 'changed'],
			[KEY_C, 'added'],
		]);
	});
});
