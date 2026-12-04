import { describe, test, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import { userEvent } from '@testing-library/user-event';
import { createRawSnippet, tick } from 'svelte';
import LangGraphHost from './__tests__/LangGraphHost.svelte';
import Conversation, { type ConversationApi } from './Conversation.svelte';
import { makeContext, makeMockClient } from './__tests__/testContext.js';
import * as mockModule from '../__tests__/mockUseStream.svelte';

// A conversation whose history load ends busy reads the thread's runs to learn the runs it joined.
vi.mock('@langchain/svelte', async () => {
	const mod = await import('../__tests__/mockUseStream.svelte');
	return { useStream: vi.fn(() => mod.mockStream), ...mod.mockSelectors };
});

let listRuns: Mock;
let cancelRun: Mock;
let stop: Mock;

function renderConversation(props: Record<string, unknown> = {}) {
	const client = makeMockClient({ runs: { list: listRuns, cancel: cancelRun } });
	const ctx = makeContext({ client, assistantId: 'assistant-1' });
	return render(LangGraphHost, {
		props: { ctx, component: Conversation, threadId: 'test-123', ...props }
	});
}

/** Render with a `children` snippet and hand back the api it receives. */
function renderForApi() {
	let api: ConversationApi | undefined;
	const children = createRawSnippet<[ConversationApi]>((getApi) => {
		api = getApi();
		return { render: () => '<div></div>' };
	});
	renderConversation({ children });
	return api!;
}

/** A runs read that answers when the test calls the returned function. */
function holdRunsRead() {
	let answer!: (runs: unknown[]) => void;
	listRuns.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	return answer;
}

beforeEach(() => {
	mockModule.resetMock();
	// Unanswered unless a test answers it.
	listRuns = vi.fn(() => new Promise(() => {}));
	cancelRun = vi.fn().mockResolvedValue(undefined);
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

describe('Conversation, Stop on a run joined at mount', () => {
	const stopButton = () => screen.getByRole('button', { name: 'Stop generating' });

	test('cancels the runs going on the server, also when the server refuses', async () => {
		// The server refuses a run that ended meanwhile; the refusal is not left unhandled.
		cancelRun.mockRejectedValue(new Error('HTTP 404'));
		listRuns.mockResolvedValue([
			{ run_id: 'run-3', status: 'pending' },
			{ run_id: 'run-2', status: 'running' },
			{ run_id: 'run-1', status: 'error' }
		]);
		mockModule.setIsLoading(true);
		renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());
		await tick();

		await userEvent.setup().click(stopButton());

		expect(stop).toHaveBeenCalledOnce();
		expect(cancelRun.mock.calls).toEqual([
			['test-123', 'run-3'],
			['test-123', 'run-2']
		]);
	});

	test('pressed before the read answered, cancels them once it does', async () => {
		const answer = holdRunsRead();
		mockModule.setIsLoading(true);
		renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());

		await userEvent.setup().click(stopButton());
		expect(cancelRun).not.toHaveBeenCalled();

		answer([{ run_id: 'run-1', status: 'running' }]);
		await waitFor(() => expect(cancelRun).toHaveBeenCalledExactlyOnceWith('test-123', 'run-1'));
	});

	test('a joined run that ended is not cancelled by a later Stop', async () => {
		listRuns.mockResolvedValue([{ run_id: 'run-1', status: 'running' }]);
		mockModule.setIsLoading(true);
		renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());
		await tick();
		// The joined run ends; the user sends, and stops that run.
		mockModule.setIsLoading(false);
		mockModule.mockStreamCallbacks.submit = vi.fn(() => mockModule.setIsLoading(true));
		const user = userEvent.setup();
		await user.type(screen.getByRole('textbox'), 'Next');
		await user.keyboard('{Enter}');
		await user.click(stopButton());

		expect(stop).toHaveBeenCalledOnce();
		expect(cancelRun).not.toHaveBeenCalled();
	});

	test('pressed before the read answered, then a send: nothing is cancelled', async () => {
		const answer = holdRunsRead();
		mockModule.mockStreamCallbacks.submit = vi.fn(() => mockModule.setIsLoading(true));
		mockModule.setIsLoading(true);
		const api = renderForApi();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());

		api.stop();
		api.submit('Next');
		// Newest first: the send's run, then the joined one.
		answer([
			{ run_id: 'run-2', status: 'pending' },
			{ run_id: 'run-1', status: 'running' }
		]);

		await tick();
		await tick();

		// A known limit: the stream follows the new run, and the joined one goes on.
		expect(cancelRun).not.toHaveBeenCalled();
	});

	test('Stop while the history loads idle cancels nothing found later', async () => {
		const answer = holdRunsRead();
		mockModule.setIsThreadLoading(true);
		const api = renderForApi();

		api.stop();
		mockModule.setIsLoading(true);
		mockModule.setIsThreadLoading(false);
		await waitFor(() => expect(listRuns).toHaveBeenCalled());
		answer([{ run_id: 'run-1', status: 'running' }]);
		await tick();
		await tick();

		expect(cancelRun).not.toHaveBeenCalled();
	});

	test('a pending run joined at mount is cancelled by a Stop once it goes', async () => {
		listRuns.mockResolvedValue([
			{ run_id: 'run-2', status: 'pending' },
			{ run_id: 'run-1', status: 'running' }
		]);
		mockModule.setIsLoading(true);
		const api = renderForApi();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());
		await tick();
		// The first run ends; the pending one goes next.
		mockModule.setIsLoading(false);
		await tick();
		mockModule.setIsLoading(true);

		api.stop();

		expect(cancelRun).toHaveBeenCalledWith('test-123', 'run-2');
	});
});

describe('Conversation, a joined run that failed', () => {
	test('shows once the stream turns idle; Retry starts a run without text', async () => {
		const submit = vi.fn();
		mockModule.mockStreamCallbacks.submit = submit;
		listRuns
			.mockResolvedValueOnce([{ run_id: 'run-1', status: 'running' }])
			.mockResolvedValueOnce([{ run_id: 'run-1', status: 'error' }]);
		mockModule.setIsLoading(true);
		renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalledOnce());
		await tick();

		// The run fails: the stream turns idle, and sets no error for a run it joined.
		mockModule.setIsLoading(false);
		await userEvent.setup().click(await screen.findByRole('button', { name: 'Retry' }));

		expect(listRuns).toHaveBeenCalledTimes(2);
		expect(submit).toHaveBeenCalledExactlyOnceWith({ messages: [] });
		expect(screen.queryByTestId('chat-error')).not.toBeInTheDocument();
	});

	test('the read after the joined run ended leaves the stream alone', async () => {
		let answer!: (runs: unknown[]) => void;
		listRuns
			.mockResolvedValueOnce([{ run_id: 'run-1', status: 'running' }])
			.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		mockModule.setIsLoading(true);
		renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalledOnce());
		await tick();
		mockModule.setIsLoading(false);
		await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));

		// A field write queued behind the joined run starts; the read saw no run going.
		mockModule.setIsLoading(true);
		answer([{ run_id: 'run-1', status: 'success' }]);
		await tick();
		await tick();

		expect(stop).not.toHaveBeenCalled();
		expect(mockModule.mockStream.isLoading).toBe(true);
	});

	test('a joined run that succeeds shows no card', async () => {
		listRuns
			.mockResolvedValueOnce([{ run_id: 'run-1', status: 'running' }])
			.mockResolvedValueOnce([{ run_id: 'run-1', status: 'success' }]);
		mockModule.setIsLoading(true);
		renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalledOnce());
		await tick();

		mockModule.setIsLoading(false);
		await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
		await tick();

		expect(screen.queryByTestId('chat-error')).not.toBeInTheDocument();
	});

	test.each(['error', 'timeout'])(
		'with no run going and the newest ended in %s, shows the card idle',
		async (status) => {
			listRuns.mockResolvedValue([
				{ run_id: 'run-2', status },
				{ run_id: 'run-1', status: 'success' }
			]);
			mockModule.setIsLoading(true);
			renderConversation();

			await screen.findByRole('button', { name: 'Retry' });
			expect(stop).toHaveBeenCalledOnce();
			expect(screen.queryByTestId('message-stopped')).not.toBeInTheDocument();
		}
	);

	test('a failure shown already is kept', async () => {
		const answer = holdRunsRead();
		mockModule.setIsLoading(true);
		const api = renderForApi();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());
		// The replay ended the busy state; a regenerate then fails to read the history.
		mockModule.setIsLoading(false);
		api.regenerate(api.messages[1]);
		await waitFor(() => expect(api.error).not.toBeNull());
		const shown = api.error;

		answer([{ run_id: 'run-1', status: 'error' }]);
		await tick();
		await tick();

		expect(api.error).toBe(shown);
	});

	/** The joined run `run-1` ends; the second read answers `second` (newest first). */
	async function joinedRunEnds(second: unknown[]) {
		listRuns
			.mockResolvedValueOnce([{ run_id: 'run-1', status: 'running' }])
			.mockResolvedValueOnce(second);
		mockModule.setIsLoading(true);
		const api = renderForApi();
		await waitFor(() => expect(listRuns).toHaveBeenCalledOnce());
		await tick();
		mockModule.setIsLoading(false);
		await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
		await tick();
		return api;
	}

	test('a run started since, still going, does not hide the joined failure', async () => {
		const api = await joinedRunEnds([
			{ run_id: 'run-2', status: 'running' },
			{ run_id: 'run-1', status: 'error' }
		]);
		expect(api.error).not.toBeNull();

		// That run is not one the conversation joined: Stop leaves its cancel to the stream.
		mockModule.setIsLoading(true);
		api.stop();
		expect(cancelRun).not.toHaveBeenCalledWith('test-123', 'run-2');
	});

	test('a run started since that succeeded does not hide the joined failure', async () => {
		const api = await joinedRunEnds([
			{ run_id: 'run-2', status: 'success' },
			{ run_id: 'run-1', status: 'error' }
		]);
		expect(api.error).not.toBeNull();
	});

	test('an error the stream shows is kept', async () => {
		const answer = holdRunsRead();
		mockModule.setIsLoading(true);
		const api = renderForApi();
		await waitFor(() => expect(listRuns).toHaveBeenCalled());
		// The stream fails (a transport error) and turns idle before the read answers.
		const streamError = new Error('Stream failed');
		mockModule.setError(streamError);
		mockModule.setIsLoading(false);
		await waitFor(() => expect(api.error).toBe(streamError));

		answer([{ run_id: 'run-1', status: 'error' }]);
		await tick();
		await tick();

		expect(api.error).toBe(streamError);
	});

	test('runs that ended while the read at mount was out are judged at once', async () => {
		let answer!: (runs: unknown[]) => void;
		listRuns
			.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
			.mockResolvedValueOnce([{ run_id: 'run-1', status: 'error' }]);
		mockModule.setIsLoading(true);
		renderConversation();
		await waitFor(() => expect(listRuns).toHaveBeenCalledOnce());
		// The stream replays the run's end and turns idle; the read saw the run still going.
		mockModule.setIsLoading(false);
		await tick();
		answer([{ run_id: 'run-1', status: 'running' }]);

		await screen.findByRole('button', { name: 'Retry' });
		expect(listRuns).toHaveBeenCalledTimes(2);
	});
});
