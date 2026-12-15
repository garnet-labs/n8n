import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';

import McpServerPublishButton from './McpServerPublishButton.vue';

const renderComponent = createComponentRenderer(McpServerPublishButton);

describe('McpServerPublishButton', () => {
	it('shows "Publish" with no dot for an unpublished server and emits publish on click', async () => {
		const { emitted } = renderComponent({
			props: {
				server: { status: 'unpublished', hasPendingChanges: true },
				canPublish: true,
			},
		});

		const button = screen.getByTestId('mcp-server-publish-button');
		expect(button).toHaveTextContent('Publish');
		expect(button).toBeEnabled();
		expect(screen.queryByTestId('mcp-server-publish-indicator')).not.toBeInTheDocument();

		await userEvent.click(button);
		expect(emitted('publish')).toHaveLength(1);
	});

	it('shows "Publish" with a dot when published with pending changes', () => {
		renderComponent({
			props: {
				server: { status: 'published', hasPendingChanges: true },
				canPublish: true,
			},
		});

		expect(screen.getByTestId('mcp-server-publish-button')).toHaveTextContent('Publish');
		expect(screen.getByTestId('mcp-server-publish-button')).toBeEnabled();
		expect(screen.getByTestId('mcp-server-publish-indicator')).toBeInTheDocument();
		expect(screen.getByTestId('mcp-server-publish-group')).toHaveAttribute(
			'data-state',
			'published-with-changes',
		);
	});

	it('shows disabled "Published" with a dot when published with no pending changes', () => {
		renderComponent({
			props: {
				server: { status: 'published', hasPendingChanges: false },
				canPublish: true,
			},
		});

		const button = screen.getByTestId('mcp-server-publish-button');
		expect(button).toHaveTextContent('Published');
		expect(button).toBeDisabled();
		expect(screen.getByTestId('mcp-server-publish-indicator')).toBeInTheDocument();
	});

	it('disables publishing when the user lacks mcpServer:publish', () => {
		renderComponent({
			props: {
				server: { status: 'published', hasPendingChanges: true },
				canPublish: false,
			},
		});

		expect(screen.getByTestId('mcp-server-publish-button')).toBeDisabled();
	});
});
