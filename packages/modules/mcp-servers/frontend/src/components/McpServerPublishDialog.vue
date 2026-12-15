<script setup lang="ts">
import {
	MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_VERSION_NAME_MAX_LENGTH,
	mcpServerChangesetSchema,
	mcpServerPublishBlockerSchema,
	type McpServerChangeset,
	type McpServerPublishBlocker,
	type McpServerResponse,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nLink,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import { AGENT_BUILDER_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';

import { getMcpServerChangeset, publishMcpServer } from '../mcp-servers.api';
import { buildPublishDefaults, type McpServerPublishDefaults } from '../utils/publish-changeset';
import { brokenReasonText } from '../utils/tool-broken-reason';

const PUBLISH_FORM_ID = 'mcp-server-publish-form';

function parseBlockers(value: unknown): McpServerPublishBlocker[] | null {
	if (!Array.isArray(value)) return null;
	const parsed: McpServerPublishBlocker[] = [];
	for (const item of value) {
		const result = mcpServerPublishBlockerSchema.safeParse(item);
		if (!result.success) return null;
		parsed.push(result.data);
	}
	return parsed;
}

const props = defineProps<{
	open: boolean;
	projectId: string;
	serverId: string;
}>();

const emit = defineEmits<{
	'update:open': [open: boolean];
	published: [server: McpServerResponse];
	'draft-changed': [];
}>();

const i18n = useI18n();
const toast = useToast();
const router = useRouter();
const rootStore = useRootStore();
const latestFetch = useLatestFetch();

const nameInputRef = useTemplateRef<InstanceType<typeof N8nInput>>('nameInput');

const loading = ref(false);
const loadError = ref(false);
const publishing = ref(false);
const staleWarning = ref(false);
const changeset = ref<McpServerChangeset | null>(null);
const defaults = ref<McpServerPublishDefaults>({ name: '', description: '' });
const versionName = ref('');
const description = ref('');

const blockers = computed(() => changeset.value?.blockers ?? []);
const hasBlockers = computed(() => blockers.value.length > 0);
const hasChanges = computed(() => changeset.value?.hasChanges ?? false);

const inputsDisabled = computed(
	() =>
		loading.value || loadError.value || publishing.value || hasBlockers.value || !hasChanges.value,
);

const isPublishDisabled = computed(
	() => inputsDisabled.value || !changeset.value || versionName.value.trim().length === 0,
);

const hasEditedDefaults = computed(
	() =>
		changeset.value !== null &&
		(versionName.value !== defaults.value.name || description.value !== defaults.value.description),
);

function applyChangeset(next: McpServerChangeset) {
	changeset.value = next;
	const generated = buildPublishDefaults(next, i18n);
	defaults.value = generated;
	versionName.value = generated.name;
	description.value = generated.description;
}

function fillFromChanges() {
	if (!changeset.value) return;
	const generated = buildPublishDefaults(changeset.value, i18n);
	defaults.value = generated;
	versionName.value = generated.name;
	description.value = generated.description;
}

function blockerHref(blocker: McpServerPublishBlocker): string | null {
	if (!blocker.targetId || blocker.reason === 'deleted' || blocker.reason === 'moved') return null;
	if (blocker.kind === 'workflow') {
		return router.resolve({
			name: VIEWS.WORKFLOW,
			params: { workflowId: blocker.targetId },
		}).href;
	}
	if (blocker.kind === 'agent' && router.hasRoute(AGENT_BUILDER_VIEW)) {
		return router.resolve({
			name: AGENT_BUILDER_VIEW,
			params: { projectId: props.projectId, agentId: blocker.targetId },
		}).href;
	}
	return null;
}

function blockerLabel(blocker: McpServerPublishBlocker): string {
	return blocker.sourceName || blocker.toolName;
}

function blockerReason(blocker: McpServerPublishBlocker): string {
	return brokenReasonText({ kind: blocker.kind, brokenReason: blocker.reason }) ?? blocker.reason;
}

async function loadChangeset() {
	const isLatest = latestFetch.next();
	loading.value = true;
	loadError.value = false;
	staleWarning.value = false;
	changeset.value = null;
	try {
		const loaded = await getMcpServerChangeset(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
		);
		if (!isLatest()) return;
		applyChangeset(loaded);
		await nextTick();
		if (!hasBlockers.value && hasChanges.value) {
			nameInputRef.value?.focus();
		}
	} catch {
		if (!isLatest()) return;
		loadError.value = true;
	} finally {
		if (isLatest()) loading.value = false;
	}
}

watch(
	() => props.open,
	(isOpen) => {
		if (isOpen) {
			void loadChangeset();
		} else {
			latestFetch.next();
			staleWarning.value = false;
		}
	},
	{ immediate: true },
);

function close() {
	if (publishing.value) return;
	emit('update:open', false);
}

async function onSubmit() {
	if (isPublishDisabled.value || !changeset.value) return;
	publishing.value = true;
	staleWarning.value = false;
	try {
		const published = await publishMcpServer(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			{
				draftVersionId: changeset.value.draftVersionId,
				name: versionName.value.trim(),
				description: description.value.trim(),
			},
		);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('mcpServers.publish.success', {
				interpolate: {
					version: String(published.publishedVersionNumber ?? changeset.value.nextVersionNumber),
				},
			}),
		});
		emit('published', published);
		emit('update:open', false);
	} catch (error) {
		if (error instanceof ResponseError && error.httpStatusCode === 409) {
			const parsed = mcpServerChangesetSchema.safeParse(error.meta?.changeset);
			if (parsed.success) {
				applyChangeset(parsed.data);
				staleWarning.value = true;
				emit('draft-changed');
				return;
			}
		}
		if (error instanceof ResponseError && error.httpStatusCode === 422) {
			const parsed = parseBlockers(error.meta?.blockers);
			if (parsed && changeset.value) {
				changeset.value = { ...changeset.value, blockers: parsed };
				return;
			}
		}
		toast.showError(error, i18n.baseText('mcpServers.publish.error'));
	} finally {
		publishing.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		:header="i18n.baseText('mcpServers.publish.dialog.title')"
		:close-on-overlay-click="false"
		@update:open="!publishing && emit('update:open', $event)"
	>
		<N8nDialogBody data-test-id="mcp-server-publish-dialog">
			<div v-if="loading" :class="$style.loadingState" data-test-id="mcp-server-publish-loading">
				<N8nSpinner size="medium" />
			</div>
			<div v-else-if="loadError" :class="$style.errorState" data-test-id="mcp-server-publish-error">
				<N8nText color="danger">{{ i18n.baseText('mcpServers.publish.dialog.loadError') }}</N8nText>
				<N8nButton
					variant="outline"
					size="small"
					:label="i18n.baseText('mcpServers.publish.dialog.retry')"
					data-test-id="mcp-server-publish-retry"
					@click="loadChangeset"
				/>
			</div>
			<form
				v-else-if="changeset"
				:id="PUBLISH_FORM_ID"
				:class="$style.form"
				@submit.prevent="onSubmit"
			>
				<N8nCallout
					v-if="hasBlockers"
					theme="danger"
					icon="status-error"
					data-test-id="mcp-server-publish-blockers"
				>
					<div :class="$style.calloutTitle">
						{{ i18n.baseText('mcpServers.publish.dialog.blockers.title') }}
					</div>
					<div>{{ i18n.baseText('mcpServers.publish.dialog.blockers.description') }}</div>
					<ul :class="$style.blockerLinks">
						<li
							v-for="blocker in blockers"
							:key="blocker.toolId"
							data-test-id="mcp-server-publish-blocker"
						>
							<N8nLink
								v-if="blockerHref(blocker)"
								size="small"
								:href="blockerHref(blocker)!"
								target="_blank"
								rel="noopener noreferrer"
							>
								{{ blockerLabel(blocker) }}
							</N8nLink>
							<span v-else>{{ blockerLabel(blocker) }}</span>
							<span :class="$style.blockerReason"> — {{ blockerReason(blocker) }}</span>
						</li>
					</ul>
				</N8nCallout>
				<N8nCallout
					v-else-if="staleWarning"
					theme="warning"
					data-test-id="mcp-server-publish-stale"
				>
					{{ i18n.baseText('mcpServers.publish.dialog.staleDraft') }}
				</N8nCallout>
				<N8nCallout
					v-if="!hasBlockers && !hasChanges"
					theme="warning"
					data-test-id="mcp-server-publish-no-changes"
				>
					{{ i18n.baseText('mcpServers.publish.dialog.noChanges') }}
				</N8nCallout>

				<N8nInputLabel
					input-name="mcp-server-version-name"
					:label="i18n.baseText('mcpServers.publish.dialog.versionNameLabel')"
					required
				>
					<N8nInput
						id="mcp-server-version-name"
						ref="nameInput"
						v-model="versionName"
						:disabled="inputsDisabled"
						size="large"
						:maxlength="MCP_SERVER_VERSION_NAME_MAX_LENGTH"
						data-test-id="mcp-server-publish-version-name"
						@keydown.enter.prevent="onSubmit"
					/>
				</N8nInputLabel>

				<N8nInputLabel
					input-name="mcp-server-version-description"
					:label="i18n.baseText('mcpServers.publish.dialog.descriptionLabel')"
				>
					<N8nInput
						id="mcp-server-version-description"
						v-model="description"
						type="textarea"
						:rows="4"
						:disabled="inputsDisabled"
						size="large"
						:maxlength="MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH"
						data-test-id="mcp-server-publish-description"
					/>
				</N8nInputLabel>

				<div v-if="hasEditedDefaults && !inputsDisabled" :class="$style.fillRow">
					<N8nButton
						variant="ghost"
						size="small"
						:label="i18n.baseText('mcpServers.publish.dialog.fillFromChanges')"
						data-test-id="mcp-server-publish-fill-from-changes"
						@click="fillFromChanges"
					/>
				</div>
			</form>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:disabled="publishing"
				:label="i18n.baseText('generic.cancel')"
				data-test-id="mcp-server-publish-cancel"
				@click="close"
			/>
			<N8nButton
				type="submit"
				:form="PUBLISH_FORM_ID"
				:disabled="isPublishDisabled"
				:loading="publishing"
				:label="i18n.baseText('mcpServers.publish.button.publish')"
				data-test-id="mcp-server-publish-confirm"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.loadingState {
	display: flex;
	justify-content: center;
	padding: var(--spacing--xl) 0;
}

.errorState {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--xs);
}

.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.calloutTitle {
	font-weight: var(--font-weight--bold);
	margin-bottom: var(--spacing--4xs);
}

.blockerLinks {
	list-style-type: disc;
	margin-top: var(--spacing--3xs);
	padding-inline-start: var(--spacing--sm);
}

.blockerLinks li {
	margin-bottom: var(--spacing--4xs);
}

.blockerReason {
	color: inherit;
}

.fillRow {
	display: flex;
	justify-content: flex-start;
}
</style>
