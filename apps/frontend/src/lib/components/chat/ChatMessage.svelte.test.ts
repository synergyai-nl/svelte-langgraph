import { describe, test, expect, beforeEach, vi } from 'vitest';
import { screen } from '@testing-library/svelte';
import { renderWithProviders } from '../__tests__/render';
import ChatMessage from './ChatMessage.svelte';
import { anAIMessage, aUserMessage } from '../__tests__/fixtures';

function renderAIComponent(overrides: Record<string, unknown> = {}) {
	const message = anAIMessage(overrides as Parameters<typeof anAIMessage>[0]);
	return renderWithProviders(ChatMessage, { message, onEdit: vi.fn(), onRegenerate: vi.fn() });
}

function renderUserComponent(overrides: Record<string, unknown> = {}) {
	const message = aUserMessage(overrides as Parameters<typeof aUserMessage>[0]);
	return renderWithProviders(ChatMessage, { message, onEdit: vi.fn(), onRegenerate: vi.fn() });
}

describe('ChatMessage', () => {
	describe('when rendering an AI message', () => {
		beforeEach(() => {
			renderAIComponent();
		});

		test('renders the message group container', () => {
			expect(screen.getByRole('group')).toBeInTheDocument();
		});

		test('marks the group as an AI message for styling-independent selection', () => {
			expect(screen.getByRole('group')).toHaveAttribute('data-message-type', 'ai');
		});

		test('displays the message text', () => {
			expect(screen.getByText('Hello from AI')).toBeInTheDocument();
		});
	});

	describe('when rendering a user message', () => {
		beforeEach(() => {
			renderUserComponent();
		});

		test('renders the message group container', () => {
			expect(screen.getByRole('group')).toBeInTheDocument();
		});

		test('marks the group as a user message for styling-independent selection', () => {
			expect(screen.getByRole('group')).toHaveAttribute('data-message-type', 'user');
		});

		test('displays the message text', () => {
			expect(screen.getByText('Hello from user')).toBeInTheDocument();
		});
	});

	describe('when rendering an AI message with thinking', () => {
		test('shows the thinking block toggle button', () => {
			renderAIComponent({ thinking: 'Let me think about this...' });
			expect(screen.getByRole('button', { name: /thinking/i })).toBeInTheDocument();
		});

		test('does not show thinking block when thinking is absent', () => {
			renderAIComponent();
			expect(screen.queryByRole('button', { name: /thinking/i })).not.toBeInTheDocument();
		});
	});

	describe('when rendering a reasoning-only AI message (thinking, no text)', () => {
		beforeEach(() => {
			renderAIComponent({ text: '', thinking: 'Let me think about this...' });
		});

		test('shows the thinking block toggle button', () => {
			expect(screen.getByRole('button', { name: /thinking/i })).toBeInTheDocument();
		});

		test('does not render a message card or copy action', () => {
			const buttons = screen.queryAllByRole('button');
			expect(buttons.some((b) => b.getAttribute('name') === 'copy')).toBe(false);
		});
	});

	describe('when rendering an AI message with both thinking and text', () => {
		beforeEach(() => {
			renderAIComponent({ text: 'Final answer', thinking: 'Let me think about this...' });
		});

		test('shows the thinking block toggle button', () => {
			expect(screen.getByRole('button', { name: /thinking/i })).toBeInTheDocument();
		});

		test('shows the message card with the copy action', () => {
			expect(screen.getByText('Final answer')).toBeInTheDocument();
			const buttons = screen.getAllByRole('button');
			expect(buttons.some((b) => b.getAttribute('name') === 'copy')).toBe(true);
		});
	});

	describe('when rendering an AI message with thinking and isThinkingActive', () => {
		test('marks the thinking pill as streaming when isThinkingActive is true', () => {
			const message = anAIMessage({ text: '', thinking: 'Let me think about this...' });
			renderWithProviders(ChatMessage, {
				message,
				onEdit: vi.fn(),
				onRegenerate: vi.fn(),
				isThinkingActive: true
			});

			expect(screen.getByRole('button', { name: /thinking/i })).toHaveAttribute(
				'data-streaming',
				'true'
			);
		});

		test('does not mark the thinking pill as streaming when isThinkingActive is omitted', () => {
			renderAIComponent({ text: '', thinking: 'Let me think about this...' });

			expect(screen.getByRole('button', { name: /thinking/i })).toHaveAttribute(
				'data-streaming',
				'false'
			);
		});

		test('does not mark the thinking pill as streaming when isThinkingActive is false', () => {
			const message = anAIMessage({ text: '', thinking: 'Let me think about this...' });
			renderWithProviders(ChatMessage, {
				message,
				onEdit: vi.fn(),
				onRegenerate: vi.fn(),
				isThinkingActive: false
			});

			expect(screen.getByRole('button', { name: /thinking/i })).toHaveAttribute(
				'data-streaming',
				'false'
			);
		});
	});

	describe('when an AI message contains links', () => {
		test.each([
			['[x](javascript:alert(1))', 'x'],
			['[x](JaVaScRiPt:alert(1))', 'x'],
			['[x](data:text/html,y)', 'x'],
			['[x](vbscript:y)', 'x'],
			['<javascript:alert(1)>', 'javascript:alert(1)'],
			['[x][r]\n\n[r]: javascript:alert(1)', 'x'],
			['<a href="javascript:alert(1)">x</a>', '<a href="javascript:alert(1)">x</a>']
		])('renders %j as text, not a link', (text, shown) => {
			const { container } = renderAIComponent({ text });
			expect(container.querySelector('a')).toBeNull();
			expect(container.querySelector('.prose')).toHaveTextContent(shown);
		});

		test.each([
			['[x](https://example.com/a)', 'https://example.com/a'],
			['[x](http://example.com)', 'http://example.com'],
			['[x](mailto:a@example.com)', 'mailto:a@example.com'],
			['[x](/docs)', '/docs'],
			['[x](#top)', '#top']
		])('keeps %j as a link', (text, href) => {
			renderAIComponent({ text });
			expect(screen.getByRole('link', { name: 'x' })).toHaveAttribute('href', href);
		});
	});

	describe('when rendering a stopped AI message', () => {
		test('labels it Stopped, keeps Copy, and offers no Regenerate or rating', () => {
			renderWithProviders(ChatMessage, {
				message: anAIMessage({ stopped: true }),
				onRegenerate: vi.fn(),
				onFeedback: vi.fn()
			});
			expect(screen.getByTestId('message-stopped')).toHaveTextContent('Stopped');
			expect(screen.getAllByRole('button').some((b) => b.getAttribute('name') === 'copy')).toBe(
				true
			);
			expect(screen.queryByRole('button', { name: 'Regenerate' })).not.toBeInTheDocument();
			expect(screen.queryByTitle(/good response/i)).not.toBeInTheDocument();
		});

		test('labels a stopped reply that has only thinking', () => {
			renderAIComponent({ text: '', thinking: 'Partial reasoning', stopped: true });
			expect(screen.getByTestId('message-stopped')).toBeInTheDocument();
		});

		test('shows no Stopped label on a reply that finished', () => {
			renderAIComponent();
			expect(screen.queryByTestId('message-stopped')).not.toBeInTheDocument();
		});
	});

	describe('when an AI message contains images', () => {
		test.each([
			['![chart](https://example.com/p.png)', 'chart'],
			['![chart][r]\n\n[r]: https://example.com/p.png', 'chart'],
			[
				'<img src="https://example.com/p.png" alt="chart">',
				'<img src="https://example.com/p.png" alt="chart">'
			]
		])('renders %j as text, not an <img>', (text, shown) => {
			const { container } = renderAIComponent({ text });
			expect(container.querySelector('img')).toBeNull();
			expect(container.querySelector('.prose')?.textContent?.trim()).toBe(shown);
		});

		test('keeps the link around an image, named by its alt text', () => {
			const { container } = renderAIComponent({
				text: '[![chart](https://example.com/p.png)](https://example.com/home)'
			});
			expect(container.querySelector('img')).toBeNull();
			expect(screen.getByRole('link', { name: 'chart' })).toHaveAttribute(
				'href',
				'https://example.com/home'
			);
			expect(container.querySelector('.prose')?.textContent?.trim()).toBe('chart');
		});
	});

	describe('with edit and regenerate handlers', () => {
		test('offers Edit on a user message', () => {
			renderUserComponent();
			expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
		});

		test('offers Regenerate on an AI message', () => {
			renderAIComponent();
			expect(screen.getByRole('button', { name: 'Regenerate' })).toBeInTheDocument();
		});
	});

	describe('without edit and regenerate handlers (read-only)', () => {
		test('offers no Edit on a user message', () => {
			renderWithProviders(ChatMessage, { message: aUserMessage() });
			expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
		});

		test('offers no Regenerate on an AI message but keeps Copy', () => {
			renderWithProviders(ChatMessage, { message: anAIMessage() });
			expect(screen.queryByRole('button', { name: 'Regenerate' })).not.toBeInTheDocument();
			expect(screen.getAllByRole('button').some((b) => b.getAttribute('name') === 'copy')).toBe(
				true
			);
		});
	});
});
