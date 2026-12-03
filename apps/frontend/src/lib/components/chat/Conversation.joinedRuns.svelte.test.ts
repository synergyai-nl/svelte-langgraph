import { describe, test, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import LangGraphHost from './__tests__/LangGraphHost.svelte';
import Conversation from './Conversation.svelte';
import { makeContext, makeMockClient } from './__tests__/testContext.js';
import * as mockModule from '../__tests__/mockUseStream.svelte';

// A conversation whose history load ends busy reads the thread's runs to learn the runs it joined.
vi.mock('@langchain/svelte', async () => {
	const mod = await import('../__tests__/mockUseStream.svelte');
	return { useStream: vi.fn(() => mod.mockStream), ...mod.mockSelectors };
});

let listRuns: Mock;
let stop: Mock;

function renderConversation() {
	const client = makeMockClient({ runs: { list: listRuns } });
	const ctx = makeContext({ client, assistantId: 'assistant-1' });
	return render(LangGraphHost, { props: { ctx, component: Conversation, threadId: 'test-123' } });
}

beforeEach(() => {
	mockModule.resetMock();
	listRuns = vi.fn();
	// As the SDK's `stop()` does: the stream is idle after it.
	stop = vi.fn(() => mockModule.setIsLoading(false));
	mockModule.mockStreamCallbacks.stop = stop;
	mockModule.setMessages([
		{ type: 'human', content: 'Question', id: 'user-1' },
		{ type: 'ai', content: 'Part of an answer', id: 'ai-1' }
	]);
});

describe('Conversation, when its history load ends busy', () => {
	test('with no run going on the server, it stops waiting; no reply is marked stopped', async () => {
		listRuns.mockResolvedValue([
			{ run_id: 'run-2', status: 'interrupted' },
			{ run_id: 'run-1', status: 'success' }
		]);
		// Still streaming: a Stop through `stopGeneration` would keep it, marked stopped.
		mockModule.setUnfinished('ai-1');
		mockModule.setIsLoading(true);
		renderConversation();

		await waitFor(() => expect(stop).toHaveBeenCalledOnce());
		expect(listRuns).toHaveBeenCalledExactlyOnceWith('test-123', {
			signal: expect.any(AbortSignal)
		});
		expect(screen.getByRole('button', { name: 'Send message' })).toBeInTheDocument();
		expect(screen.queryByTestId('message-stopped')).not.toBeInTheDocument();
	});

	test('with a run going, it keeps following it', async () => {
		listRuns.mockResolvedValue([{ run_id: 'run-1', status: 'running' }]);
		mockModule.setIsLoading(true);
		renderConversation();

		await waitFor(() => expect(listRuns).toHaveBeenCalled());
		await tick();
		expect(stop).not.toHaveBeenCalled();
	});

	test('a failed read leaves the stream as it was', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		listRuns.mockRejectedValue(new Error('HTTP 502'));
		mockModule.setIsLoading(true);
		renderConversation();

		await waitFor(() => expect(warn).toHaveBeenCalled());
		expect(stop).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	test('the read is cancelled when the conversation goes', async () => {
		listRuns.mockReturnValue(new Promise(() => {}));
		mockModule.setIsLoading(true);
		const { unmount } = renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());

		unmount();

		expect(listRuns.mock.calls[0][1].signal.aborted).toBe(true);
	});

	test('a history load that ends idle reads no runs', async () => {
		renderConversation();
		await tick();

		expect(listRuns).not.toHaveBeenCalled();
	});
});
