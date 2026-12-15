import {
	MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_VERSION_NAME_MAX_LENGTH,
	type McpServerCapabilityChange,
	type McpServerChangeset,
} from '@n8n/api-types';
import type { useI18n } from '@n8n/i18n';

export type McpServerPublishDefaults = {
	name: string;
	description: string;
};

type I18nInstance = ReturnType<typeof useI18n>;

function truncate(value: string, maxLength: number): string {
	return value.length <= maxLength ? value : value.slice(0, maxLength).trimEnd();
}

function formatChangedItem(item: McpServerCapabilityChange): string {
	return item.previousToolName && item.previousToolName !== item.toolName
		? `${item.previousToolName} → ${item.toolName}`
		: item.toolName;
}

/**
 * Builds the default version name and description for the publish dialog from a changeset,
 * with no AI call:
 * - Version name comes from the largest change category (e.g. "Add post_to_slack and 2 more").
 * - Description has one line for each type of change (Added, Changed, Removed, rename, URL, description).
 */
export function buildPublishDefaults(
	changeset: McpServerChangeset,
	i18n: I18nInstance,
): McpServerPublishDefaults {
	const allCapabilities = [
		...changeset.capabilities.node,
		...changeset.capabilities.skill,
		...changeset.capabilities.workflow,
		...changeset.capabilities.agent,
	];

	const added = allCapabilities.filter((item) => item.change === 'added');
	const changed = allCapabilities.filter((item) => item.change === 'changed');
	const removed = allCapabilities.filter((item) => item.change === 'removed');

	const nameChanged =
		!changeset.isFirstPublish &&
		changeset.name.before !== null &&
		changeset.name.before !== changeset.name.after;
	const slugChanged =
		!changeset.isFirstPublish &&
		changeset.slug.before !== null &&
		changeset.slug.before !== changeset.slug.after;
	const descriptionChanged =
		!changeset.isFirstPublish &&
		changeset.description.before !== null &&
		changeset.description.before !== changeset.description.after;

	const metadataChangeCount =
		(nameChanged ? 1 : 0) + (slugChanged ? 1 : 0) + (descriptionChanged ? 1 : 0);

	const name = buildVersionName(
		changeset,
		{ added, changed, removed, nameChanged, slugChanged, descriptionChanged, metadataChangeCount },
		i18n,
	);
	const description = buildVersionDescription(
		changeset,
		{ added, changed, removed, nameChanged, slugChanged, descriptionChanged },
		i18n,
	);

	return {
		name: truncate(name, MCP_SERVER_VERSION_NAME_MAX_LENGTH),
		description: truncate(description, MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH),
	};
}

function buildVersionName(
	changeset: McpServerChangeset,
	summary: {
		added: McpServerCapabilityChange[];
		changed: McpServerCapabilityChange[];
		removed: McpServerCapabilityChange[];
		nameChanged: boolean;
		slugChanged: boolean;
		descriptionChanged: boolean;
		metadataChangeCount: number;
	},
	i18n: I18nInstance,
): string {
	const buckets = [
		{ kind: 'add' as const, items: summary.added },
		{ kind: 'change' as const, items: summary.changed },
		{ kind: 'remove' as const, items: summary.removed },
	];
	let largest = buckets[0];
	for (const bucket of buckets.slice(1)) {
		if (bucket.items.length > largest.items.length) {
			largest = bucket;
		}
	}

	if (largest.items.length > 0) {
		const otherCapabilities =
			summary.added.length + summary.changed.length + summary.removed.length - largest.items.length;
		const otherCount = otherCapabilities + summary.metadataChangeCount;
		const first = largest.items[0].toolName;

		if (largest.items.length === 1 && otherCount === 0) {
			return i18n.baseText(`mcpServers.publish.defaults.name.${largest.kind}One`, {
				interpolate: { name: first },
			});
		}
		if (largest.items.length === 2 && otherCount === 0) {
			return i18n.baseText(`mcpServers.publish.defaults.name.${largest.kind}Two`, {
				interpolate: { first, second: largest.items[1].toolName },
			});
		}
		const moreCount = largest.items.length - 1 + otherCount;
		return i18n.baseText(`mcpServers.publish.defaults.name.${largest.kind}More`, {
			interpolate: { name: first, count: String(moreCount) },
		});
	}

	if (summary.slugChanged) {
		const extra = summary.metadataChangeCount - 1;
		return extra > 0
			? i18n.baseText('mcpServers.publish.defaults.name.urlChangedMore', {
					interpolate: { count: String(extra) },
				})
			: i18n.baseText('mcpServers.publish.defaults.name.urlChanged');
	}
	if (summary.nameChanged) {
		const extra = summary.metadataChangeCount - 1;
		return extra > 0
			? i18n.baseText('mcpServers.publish.defaults.name.renamedMore', {
					interpolate: { count: String(extra) },
				})
			: i18n.baseText('mcpServers.publish.defaults.name.renamed', {
					interpolate: { name: changeset.name.after },
				});
	}
	if (summary.descriptionChanged) {
		return i18n.baseText('mcpServers.publish.defaults.name.descriptionChanged');
	}
	if (changeset.isFirstPublish) {
		return i18n.baseText('mcpServers.publish.defaults.initialPublish');
	}
	return i18n.baseText('mcpServers.publish.defaults.versionFallback', {
		interpolate: { version: String(changeset.nextVersionNumber) },
	});
}

function buildVersionDescription(
	changeset: McpServerChangeset,
	summary: {
		added: McpServerCapabilityChange[];
		changed: McpServerCapabilityChange[];
		removed: McpServerCapabilityChange[];
		nameChanged: boolean;
		slugChanged: boolean;
		descriptionChanged: boolean;
	},
	i18n: I18nInstance,
): string {
	const lines: string[] = [];

	if (summary.added.length > 0) {
		lines.push(
			i18n.baseText('mcpServers.publish.defaults.description.added', {
				interpolate: { items: summary.added.map((item) => item.toolName).join(', ') },
			}),
		);
	}
	if (summary.changed.length > 0) {
		lines.push(
			i18n.baseText('mcpServers.publish.defaults.description.changed', {
				interpolate: { items: summary.changed.map(formatChangedItem).join(', ') },
			}),
		);
	}
	if (summary.removed.length > 0) {
		lines.push(
			i18n.baseText('mcpServers.publish.defaults.description.removed', {
				interpolate: { items: summary.removed.map((item) => item.toolName).join(', ') },
			}),
		);
	}
	if (summary.nameChanged && changeset.name.before !== null) {
		lines.push(
			i18n.baseText('mcpServers.publish.defaults.description.renamed', {
				interpolate: { before: changeset.name.before, after: changeset.name.after },
			}),
		);
	}
	if (summary.slugChanged && changeset.slug.before !== null) {
		lines.push(
			i18n.baseText('mcpServers.publish.defaults.description.urlChanged', {
				interpolate: { before: changeset.slug.before, after: changeset.slug.after },
			}),
		);
	}
	if (summary.descriptionChanged) {
		lines.push(i18n.baseText('mcpServers.publish.defaults.description.descriptionChanged'));
	}

	return lines.join('\n');
}
