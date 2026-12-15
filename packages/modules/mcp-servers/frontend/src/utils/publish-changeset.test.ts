import type { McpServerChangeset } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';

import { buildPublishDefaults } from './publish-changeset';

const DRAFT_ID = '0190a8d6-4a2e-7000-8000-0000000000d1';

function makeChangeset(overrides: Partial<McpServerChangeset> = {}): McpServerChangeset {
	return {
		draftVersionId: DRAFT_ID,
		isFirstPublish: false,
		nextVersionNumber: 4,
		hasChanges: true,
		name: { before: 'Marketing tools', after: 'Marketing tools' },
		slug: { before: 'marketing-tools', after: 'marketing-tools' },
		description: { before: 'Tools for marketing.', after: 'Tools for marketing.' },
		capabilities: { node: [], skill: [], workflow: [], agent: [] },
		blockers: [],
		...overrides,
	};
}

describe('buildPublishDefaults', () => {
	const i18n = useI18n();

	it('builds name for two added capabilities across groups and lists them in description', () => {
		const changeset = makeChangeset({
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

		expect(buildPublishDefaults(changeset, i18n)).toEqual({
			name: 'Add post_to_slack and brand_voice',
			description: 'Added: post_to_slack, brand_voice',
		});
	});

	it('picks the largest change category for the version name and writes one description line per change type', () => {
		const changeset = makeChangeset({
			name: { before: 'Marketing tools', after: 'Growth tools' },
			slug: { before: 'marketing-tools', after: 'growth-tools' },
			description: { before: 'Old copy', after: 'New copy' },
			capabilities: {
				node: [
					{
						id: '0190a8d6-4a2e-7000-8000-0000000000a1',
						kind: 'node',
						change: 'added',
						toolName: 'post_to_slack',
						previousToolName: null,
					},
					{
						id: '0190a8d6-4a2e-7000-8000-0000000000a2',
						kind: 'node',
						change: 'added',
						toolName: 'send_email',
						previousToolName: null,
					},
				],
				skill: [],
				workflow: [
					{
						id: '0190a8d6-4a2e-7000-8000-0000000000a3',
						kind: 'workflow',
						change: 'changed',
						toolName: 'quarterly_report',
						previousToolName: 'sales_report',
					},
				],
				agent: [
					{
						id: '0190a8d6-4a2e-7000-8000-0000000000a4',
						kind: 'agent',
						change: 'removed',
						toolName: 'legacy_bot',
						previousToolName: null,
					},
				],
			},
		});

		expect(buildPublishDefaults(changeset, i18n)).toEqual({
			name: 'Add post_to_slack and 6 more',
			description: [
				'Added: post_to_slack, send_email',
				'Changed: sales_report → quarterly_report',
				'Removed: legacy_bot',
				'Renamed server: Marketing tools to Growth tools',
				'Changed URL: marketing-tools to growth-tools. Connected people must add the new URL and sign in again.',
				'Updated server description.',
			].join('\n'),
		});
	});

	it('lists every capability on the first publish without treating name or URL as renamed', () => {
		const changeset = makeChangeset({
			isFirstPublish: true,
			nextVersionNumber: 1,
			name: { before: null, after: 'Sales tools' },
			slug: { before: null, after: 'sales-tools' },
			description: { before: null, after: 'For sales.' },
			capabilities: {
				node: [],
				skill: [],
				workflow: [
					{
						id: '0190a8d6-4a2e-7000-8000-0000000000a1',
						kind: 'workflow',
						change: 'added',
						toolName: 'get_pipeline',
						previousToolName: null,
					},
				],
				agent: [],
			},
		});

		expect(buildPublishDefaults(changeset, i18n)).toEqual({
			name: 'Add get_pipeline',
			description: 'Added: get_pipeline',
		});
	});

	it('falls back to "Initial publish" when first publish has no capabilities', () => {
		const changeset = makeChangeset({
			isFirstPublish: true,
			nextVersionNumber: 1,
			name: { before: null, after: 'Empty server' },
			slug: { before: null, after: 'empty-server' },
			description: { before: null, after: '' },
		});

		expect(buildPublishDefaults(changeset, i18n)).toEqual({
			name: 'Initial publish',
			description: '',
		});
	});

	it('uses URL change when only metadata changed', () => {
		const changeset = makeChangeset({
			slug: { before: 'old-slug', after: 'new-slug' },
		});

		expect(buildPublishDefaults(changeset, i18n)).toEqual({
			name: 'Change server URL',
			description:
				'Changed URL: old-slug to new-slug. Connected people must add the new URL and sign in again.',
		});
	});
});
