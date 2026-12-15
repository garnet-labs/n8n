import type {
	McpServerCapabilityChange,
	McpServerChangeset,
	McpServerToolKind,
	McpServerToolUnpublishedChange,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import { storedSkillName } from './mcp-server-skill-item';
import { readInputSettings, writeInputSettings } from './mcp-server-tool-data';

/** Minimal tool fields needed to compare two versions of a server. */
export type ComparableMcpServerTool = {
	key: string;
	kind: McpServerToolKind;
	targetId: string | null;
	toolName: string;
	description: string;
	toolData: Record<string, unknown> | null;
};

/**
 * Deterministic deep equality for JSON values. Object keys are compared independent of insertion
 * order, because Postgres JSONB reorders keys on read.
 */
export function canonicalJsonEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (a === null || b === null || typeof a !== typeof b) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((item, index) => canonicalJsonEqual(item, b[index]));
	}
	if (isRecord(a) && isRecord(b)) {
		const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
		const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
		if (aKeys.length !== bKeys.length) return false;
		return aKeys.every(
			(key) => Object.prototype.hasOwnProperty.call(b, key) && canonicalJsonEqual(a[key], b[key]),
		);
	}
	return false;
}

function normalizedWorkflowInputs(toolData: Record<string, unknown> | null) {
	const settings = readInputSettings(toolData);
	return settings.size === 0 ? null : writeInputSettings(settings);
}

/**
 * Whether a capability changed between the published version and the draft.
 * Changed means any difference in the tool name, the description, the inputs/node settings,
 * or the target. Skills keep their content outside the server version, so only `targetId` counts.
 */
export function isMcpServerToolChanged(
	draft: ComparableMcpServerTool,
	published: ComparableMcpServerTool,
): boolean {
	if (draft.kind !== published.kind || draft.targetId !== published.targetId) return true;
	if (draft.kind === 'skill') return false;
	if (draft.toolName !== published.toolName || draft.description !== published.description) {
		return true;
	}
	if (draft.kind === 'workflow') {
		return !canonicalJsonEqual(
			normalizedWorkflowInputs(draft.toolData),
			normalizedWorkflowInputs(published.toolData),
		);
	}
	if (draft.kind === 'node') {
		return !canonicalJsonEqual(draft.toolData, published.toolData);
	}
	return false;
}

function displayNameOf(
	tool: ComparableMcpServerTool,
	resolveSkillName: (skillId: string) => string | undefined,
): string {
	if (tool.kind !== 'skill') return tool.toolName;
	const skillId = tool.targetId ?? '';
	return resolveSkillName(skillId) ?? storedSkillName(tool.toolData, skillId);
}

/**
 * Compares the tools of the draft with the tools of the published version (`null` when the server
 * has never been published), returning Added, Changed, and Removed capabilities grouped by kind.
 */
export function diffMcpServerTools(
	draftTools: ComparableMcpServerTool[],
	publishedTools: ComparableMcpServerTool[] | null,
	resolveSkillName: (skillId: string) => string | undefined = () => undefined,
): McpServerChangeset['capabilities'] {
	const groups: McpServerChangeset['capabilities'] = {
		node: [],
		skill: [],
		workflow: [],
		agent: [],
	};
	const push = (item: McpServerCapabilityChange) => {
		groups[item.kind].push(item);
	};

	if (publishedTools === null) {
		for (const draft of draftTools) {
			push({
				id: draft.key,
				kind: draft.kind,
				change: 'added',
				toolName: displayNameOf(draft, resolveSkillName),
				previousToolName: null,
			});
		}
		return groups;
	}

	const publishedByKey = new Map(publishedTools.map((tool) => [tool.key, tool]));
	const draftKeys = new Set(draftTools.map((tool) => tool.key));

	for (const draft of draftTools) {
		const previous = publishedByKey.get(draft.key);
		if (!previous) {
			push({
				id: draft.key,
				kind: draft.kind,
				change: 'added',
				toolName: displayNameOf(draft, resolveSkillName),
				previousToolName: null,
			});
		} else if (isMcpServerToolChanged(draft, previous)) {
			const currentName = displayNameOf(draft, resolveSkillName);
			const prevName = displayNameOf(previous, resolveSkillName);
			push({
				id: draft.key,
				kind: draft.kind,
				change: 'changed',
				toolName: currentName,
				previousToolName: prevName !== currentName ? prevName : null,
			});
		}
	}

	for (const previous of publishedTools) {
		if (!draftKeys.has(previous.key)) {
			push({
				id: previous.key,
				kind: previous.kind,
				change: 'removed',
				toolName: displayNameOf(previous, resolveSkillName),
				previousToolName: null,
			});
		}
	}

	return groups;
}

/** Counts every added, changed, or removed capability across all groups. */
export function countCapabilityChanges(capabilities: McpServerChangeset['capabilities']): number {
	return (
		capabilities.node.length +
		capabilities.skill.length +
		capabilities.workflow.length +
		capabilities.agent.length
	);
}

/**
 * Per-tool unpublished change status (`'added' | 'changed'`) for the Build tab chips.
 * Unchanged tools are omitted from the map.
 */
export function unpublishedChangesByToolKey(
	draftTools: ComparableMcpServerTool[],
	publishedTools: ComparableMcpServerTool[] | null,
): Map<string, McpServerToolUnpublishedChange> {
	const result = new Map<string, McpServerToolUnpublishedChange>();
	if (publishedTools === null) {
		for (const draft of draftTools) result.set(draft.key, 'added');
		return result;
	}
	const publishedByKey = new Map(publishedTools.map((tool) => [tool.key, tool]));
	for (const draft of draftTools) {
		const previous = publishedByKey.get(draft.key);
		if (!previous) {
			result.set(draft.key, 'added');
		} else if (isMcpServerToolChanged(draft, previous)) {
			result.set(draft.key, 'changed');
		}
	}
	return result;
}
