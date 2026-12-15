<script setup lang="ts">
import type { McpServerResponse } from '@n8n/api-types';
import {
	N8nActionDropdown,
	N8nButton,
	N8nIconButton,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

export type McpServerPublishMenuAction = 'publish';

type PublishButtonState = 'not-published' | 'published-no-changes' | 'published-with-changes';

const props = withDefaults(
	defineProps<{
		server: Pick<McpServerResponse, 'status' | 'hasPendingChanges'>;
		canPublish: boolean;
		publishing?: boolean;
	}>(),
	{
		publishing: false,
	},
);

const emit = defineEmits<{
	publish: [];
}>();

const i18n = useI18n();

const publishState = computed<PublishButtonState>(() => {
	if (props.server.status !== 'published') return 'not-published';
	return props.server.hasPendingChanges ? 'published-with-changes' : 'published-no-changes';
});

const buttonConfig = computed(() => {
	switch (publishState.value) {
		case 'not-published':
			return {
				text: i18n.baseText('mcpServers.publish.button.publish'),
				enabled: true,
				showIndicator: false,
				indicatorClass: '',
			};
		case 'published-with-changes':
			return {
				text: i18n.baseText('mcpServers.publish.button.publish'),
				enabled: true,
				showIndicator: true,
				indicatorClass: 'changes',
			};
		case 'published-no-changes':
		default:
			return {
				text: i18n.baseText('mcpServers.publish.button.published'),
				enabled: false,
				showIndicator: true,
				indicatorClass: 'published',
			};
	}
});

const isPublishDisabled = computed(
	() => !buttonConfig.value.enabled || props.publishing || !props.canPublish,
);

const dropdownActions = computed<Array<ActionDropdownItem<McpServerPublishMenuAction>>>(() => [
	{
		id: 'publish',
		label: i18n.baseText('mcpServers.publish.dropdown.publish'),
		disabled: isPublishDisabled.value,
	},
]);

function onPublishClick() {
	if (isPublishDisabled.value) return;
	emit('publish');
}

function onDropdownSelect(action: McpServerPublishMenuAction) {
	if (action === 'publish') onPublishClick();
}
</script>

<template>
	<div
		:class="$style.buttonGroup"
		:data-state="publishState"
		data-test-id="mcp-server-publish-group"
	>
		<N8nButton
			:class="$style.groupButtonLeft"
			:loading="publishing"
			:disabled="isPublishDisabled"
			variant="ghost"
			data-test-id="mcp-server-publish-button"
			data-attr="mcp-server-publish-button"
			@click="onPublishClick"
		>
			<div :class="$style.flex">
				<span
					v-if="buttonConfig.showIndicator"
					:class="[
						$style.indicatorDot,
						{
							[$style.indicatorPublished]: buttonConfig.indicatorClass === 'published',
							[$style.indicatorChanges]: buttonConfig.indicatorClass === 'changes',
						},
					]"
					data-test-id="mcp-server-publish-indicator"
				/>
				<span :class="{ [$style.indicatorPublishedText]: publishState === 'published-no-changes' }">
					{{ buttonConfig.text }}
				</span>
			</div>
		</N8nButton>
		<N8nActionDropdown
			:items="dropdownActions"
			placement="bottom-end"
			data-test-id="mcp-server-publish-dropdown"
			@select="onDropdownSelect"
		>
			<template #activator>
				<N8nIconButton
					:class="$style.groupButtonRight"
					variant="ghost"
					icon="chevron-down"
					:aria-label="i18n.baseText('mcpServers.publish.dropdown.ariaLabel')"
					data-test-id="mcp-server-publish-dropdown-trigger"
				/>
			</template>
		</N8nActionDropdown>
	</div>
</template>

<style module lang="scss">
.buttonGroup {
	display: inline-flex;
	border: var(--border);
	border-radius: var(--radius--full);
}

.groupButtonLeft,
.groupButtonLeft:disabled,
.groupButtonLeft:hover:disabled {
	border-top-right-radius: 0;
	border-bottom-right-radius: 0;
	border-right-color: transparent;
}

.groupButtonLeft:hover {
	border-right-color: inherit;
}

.groupButtonRight {
	border-top-left-radius: 0;
	border-bottom-left-radius: 0;
	border-left: var(--border);
}

.buttonGroup:has(.groupButtonLeft:not([aria-disabled='true']):hover) .groupButtonRight {
	border-left-color: transparent;
}

.indicatorDot {
	height: var(--spacing--2xs);
	width: var(--spacing--2xs);
	border-radius: 50%;
	display: inline-block;
	margin-inline-end: var(--spacing--2xs);
}

.indicatorPublished {
	background-color: var(--color--mint-600);
}

.indicatorPublishedText {
	color: var(--color--text--tint-1);
}

.indicatorChanges {
	background-color: var(--color--yellow-500);
}

.flex {
	display: flex;
	align-items: center;
}
</style>
