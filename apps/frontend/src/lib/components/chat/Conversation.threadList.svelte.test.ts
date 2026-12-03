import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import { ThreadListState } from '@svelte-langgraph/client';
import { tick } from 'svelte';
import LangGraphHost from './__tests__/LangGraphHost.svelte';
import LangGraphSurfaceHost from './__tests__/LangGraphSurfaceHost.svelte';
import Conversation from './Conversation.svelte';
import { makeContext, makeMockClient } from './__tests__/testContext.js';
import * as mockModule from '../__tests__/mockUseStream.svelte';

/**
 * Ported from the deleted `Chat.threadList.svelte.test.ts` (git history at `906acf6`) onto
 * `Conversation` + a real `LangGraphContext`. The old suite spied on a lightweight
 * thread-list-refresh context from the client package; `Conversation` instead calls
 * `ctx.threadList.refresh()` directly, so here `ctx.threadList.refresh` is spied on the real
 * `LangGraphContext` built for each test — assertions are otherwise unchanged.
 */

// Mock useStream — this is the key dependency
vi.mock('@langchain/svelte', async () => {
	const mod = await import('../__tests__/mockUseStream.svelte');
	return { useStream: vi.fn(() => mod.mockStream), ...mod.mockSelectors };
});

// Backing mocks for the frontend-driven thread-titling effects under test below (SLG-117).
const threadsGetMock = vi.fn().mockResolvedValue({ metadata: {} });
const threadsUpdateMock = vi.fn().mockResolvedValue({});
const generateTitleMock = vi.fn().mockResolvedValue({ title: 'Generated Title' });

function renderConversationWithRefresh(options: { titles?: boolean } = {}) {
	return renderWithCtx(options).refresh;
}

function renderWithCtx(options: { titles?: boolean } = {}) {
	const client = makeMockClient({
		threads: { get: threadsGetMock, update: threadsUpdateMock },
		generateTitle: generateTitleMock
	});
	const ctx = makeContext({ client, assistantId: 'assistant-1', titles: options.titles });
	const refresh = vi.spyOn(ctx.threadList, 'refresh').mockImplementation(() => {});
	render(LangGraphHost, {
		props: { ctx, component: Conversation, threadId: 'test-123' }
	});
	return { refresh, ctx };
}

beforeEach(() => {
	mockModule.resetMock();
	// Default to an already-titled thread, so `ensureThreadTitle` is a no-op unless a test opts
	// into an untitled thread explicitly.
	threadsGetMock.mockReset().mockResolvedValue({ metadata: { title: 'Existing Title' } });
	threadsUpdateMock.mockReset().mockResolvedValue({});
	generateTitleMock.mockReset().mockResolvedValue({ title: 'Generated Title' });
});

const openingExchange = [
	{ type: 'human', content: 'Hello', id: 'user-1' },
	{ type: 'ai', content: 'Hi there!', id: 'ai-1' }
];

describe('Conversation thread-list refresh notification', () => {
	test('does not refresh on an empty settled mount', async () => {
		const refresh = renderConversationWithRefresh();

		await tick();

		expect(refresh).not.toHaveBeenCalled();
	});

	test('does not refresh while a run is still streaming', async () => {
		mockModule.setMessages([{ type: 'human', content: 'Hello', id: 'user-1' }]);
		mockModule.setIsLoading(true);

		const refresh = renderConversationWithRefresh();

		await tick();

		expect(refresh).not.toHaveBeenCalled();
	});

	test('refreshes exactly once when a run settles with messages', async () => {
		mockModule.setMessages([{ type: 'human', content: 'Hello', id: 'user-1' }]);
		mockModule.setIsLoading(true);

		const refresh = renderConversationWithRefresh();
		await tick();
		expect(refresh).not.toHaveBeenCalled();

		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'Hi there!', id: 'ai-1' }
		]);
		mockModule.setIsLoading(false);
		await tick();

		expect(refresh).toHaveBeenCalledTimes(1);
	});

	test('does not refresh again when nothing changed', async () => {
		mockModule.setMessages([{ type: 'human', content: 'Hello', id: 'user-1' }]);
		mockModule.setIsLoading(true);

		const refresh = renderConversationWithRefresh();
		await tick();

		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'Hi there!', id: 'ai-1' }
		]);
		mockModule.setIsLoading(false);
		await tick();
		expect(refresh).toHaveBeenCalledTimes(1);

		// Same thread, same message count — a re-render must not re-notify.
		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'Hi there!', id: 'ai-1' }
		]);
		await tick();

		expect(refresh).toHaveBeenCalledTimes(1);
	});

	test('does not refresh when history hydrates after mount without a run ever loading', async () => {
		// isLoading stays false throughout — this simulates an existing thread's history fetch
		// resolving asynchronously after mount, not a run settling.
		const refresh = renderConversationWithRefresh();
		await tick();
		expect(refresh).not.toHaveBeenCalled();

		mockModule.setMessages([{ type: 'human', content: 'Hello', id: 'user-1' }]);
		await tick();
		expect(refresh).not.toHaveBeenCalled();

		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'Hi there!', id: 'ai-1' }
		]);
		await tick();

		expect(refresh).not.toHaveBeenCalled();
	});

	test('refreshes on a same-length message replacement (regenerate)', async () => {
		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'Hi there!', id: 'ai-1' }
		]);
		mockModule.setIsLoading(true);

		const refresh = renderConversationWithRefresh();
		await tick();
		expect(refresh).not.toHaveBeenCalled();

		// Regenerate replaces the AI message in place — same length, different content.
		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'A different answer!', id: 'ai-2' }
		]);
		mockModule.setIsLoading(false);
		await tick();

		expect(refresh).toHaveBeenCalledTimes(1);
	});

	test('refreshes on every settle within the same mount, not just the first', async () => {
		mockModule.setMessages([{ type: 'human', content: 'Hello', id: 'user-1' }]);
		mockModule.setIsLoading(true);

		const refresh = renderConversationWithRefresh();
		await tick();

		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'Hi there!', id: 'ai-1' }
		]);
		mockModule.setIsLoading(false);
		await tick();
		expect(refresh).toHaveBeenCalledTimes(1);

		// A second run starts and settles in the same mount — must refresh again.
		mockModule.setIsLoading(true);
		await tick();

		mockModule.setMessages([
			{ type: 'human', content: 'Hello', id: 'user-1' },
			{ type: 'ai', content: 'Hi there!', id: 'ai-1' },
			{ type: 'human', content: 'Another message', id: 'user-2' },
			{ type: 'ai', content: 'Another reply', id: 'ai-2' }
		]);
		mockModule.setIsLoading(false);
		await tick();

		expect(refresh).toHaveBeenCalledTimes(2);
	});
});

describe('Frontend-driven thread titling (SLG-117)', () => {
	test('unmount aborts the title request and prevents a late metadata write', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });
		let resolveTitle!: (value: { title: string }) => void;
		generateTitleMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveTitle = resolve;
				})
		);
		mockModule.setMessages(openingExchange);
		const client = makeMockClient({
			threads: { get: threadsGetMock, update: threadsUpdateMock },
			generateTitle: generateTitleMock
		});
		const ctx = makeContext({ client, assistantId: 'assistant-1' });
		const refresh = vi.spyOn(ctx.threadList, 'refresh').mockImplementation(() => {});
		const { unmount } = render(LangGraphHost, {
			props: { ctx, component: Conversation, threadId: 'test-123' }
		});
		await waitFor(() => expect(generateTitleMock).toHaveBeenCalledOnce());
		const signal = generateTitleMock.mock.calls[0][1] as AbortSignal;
		unmount();
		expect(signal.aborted).toBe(true);
		resolveTitle({ title: 'Late Title' });
		await tick();
		expect(threadsUpdateMock).not.toHaveBeenCalled();
		expect(refresh).not.toHaveBeenCalled();
	});

	test('settle triggers a title request and metadata PATCH, then refreshes again once titled', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });

		const refresh = renderConversationWithRefresh();
		await tick();

		mockModule.setIsLoading(true);
		await tick();
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(false);
		await tick();

		// The settle's own refresh (unrelated to titling) fires immediately.
		expect(refresh).toHaveBeenCalledTimes(1);

		await waitFor(() => expect(generateTitleMock).toHaveBeenCalledTimes(1));
		expect(generateTitleMock).toHaveBeenCalledWith(
			openingExchange.map(({ type, content }) => ({ type, content })),
			expect.any(AbortSignal)
		);
		await waitFor(() =>
			expect(threadsUpdateMock).toHaveBeenCalledWith('test-123', {
				metadata: { title: 'Generated Title' }
			})
		);
		// A second refresh fires once the awaited title request actually lands.
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
	});

	test('an existing metadata title (a user rename) is left alone — no request, no PATCH', async () => {
		threadsGetMock.mockResolvedValue({ metadata: { title: 'Renamed by the user' } });

		const refresh = renderConversationWithRefresh();
		await tick();

		mockModule.setIsLoading(true);
		await tick();
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(false);
		await tick();

		await waitFor(() => expect(threadsGetMock).toHaveBeenCalledTimes(1));
		await tick();
		expect(generateTitleMock).not.toHaveBeenCalled();
		expect(threadsUpdateMock).not.toHaveBeenCalled();
		// The settle's ordinary refresh still fires — only titling is skipped.
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	test('a rename landing while the title request is in flight is not overwritten', async () => {
		// Untitled at the pre-run check; renamed by the time the pre-PATCH re-check runs.
		threadsGetMock
			.mockResolvedValueOnce({ metadata: {} })
			.mockResolvedValue({ metadata: { title: 'Renamed mid-run' } });

		renderConversationWithRefresh();
		await tick();

		mockModule.setIsLoading(true);
		await tick();
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(false);
		await tick();

		await waitFor(() => expect(generateTitleMock).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(threadsGetMock).toHaveBeenCalledTimes(2));
		await tick();
		expect(threadsUpdateMock).not.toHaveBeenCalled();
	});

	test('a failed title request is retried on the next settle', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });
		generateTitleMock.mockRejectedValueOnce(new Error('model blip'));

		renderConversationWithRefresh();
		await tick();

		mockModule.setIsLoading(true);
		await tick();
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(false);
		await tick();
		await waitFor(() => expect(generateTitleMock).toHaveBeenCalledTimes(1));
		await tick();
		expect(threadsUpdateMock).not.toHaveBeenCalled();

		// A second settle (e.g. a follow-up message) retries rather than staying stuck.
		mockModule.setIsLoading(true);
		await tick();
		mockModule.setIsLoading(false);
		await tick();

		await waitFor(() => expect(generateTitleMock).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(threadsUpdateMock).toHaveBeenCalledTimes(1));
	});

	test('mount backfill titles a pre-existing untitled thread once history has loaded', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });

		mockModule.setIsThreadLoading(true);
		const refresh = renderConversationWithRefresh();
		await tick();

		mockModule.setMessages(openingExchange);
		mockModule.setIsThreadLoading(false);
		await tick();

		await waitFor(() => expect(generateTitleMock).toHaveBeenCalledTimes(1));
		await waitFor(() =>
			expect(threadsUpdateMock).toHaveBeenCalledWith('test-123', {
				metadata: { title: 'Generated Title' }
			})
		);
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
	});

	test('single-flight: a settle that lands while a title request is already in flight starts no second run', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });
		let resolveWait!: (value: { title: string }) => void;
		generateTitleMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveWait = resolve;
				})
		);

		renderConversationWithRefresh();
		await tick();

		mockModule.setIsLoading(true);
		await tick();
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(false);
		await tick();
		await waitFor(() => expect(generateTitleMock).toHaveBeenCalledTimes(1));

		// A second settle fires while the first title request is still unresolved.
		mockModule.setIsLoading(true);
		await tick();
		mockModule.setIsLoading(false);
		await tick();
		await tick();

		expect(generateTitleMock).toHaveBeenCalledTimes(1);

		resolveWait({ title: 'Generated Title' });
		await waitFor(() => expect(threadsUpdateMock).toHaveBeenCalledTimes(1));
	});
});

describe('Conversation with titles disabled', () => {
	test('requests no title on a settled run, nor reads thread metadata', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });
		const refresh = renderConversationWithRefresh({ titles: false });
		await tick();

		mockModule.setIsLoading(true);
		await tick();
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(false);
		await tick();

		// The thread list still refreshes on settle; only titling is off.
		expect(refresh).toHaveBeenCalledTimes(1);
		await tick();
		expect(generateTitleMock).not.toHaveBeenCalled();
		expect(threadsGetMock).not.toHaveBeenCalled();
		expect(threadsUpdateMock).not.toHaveBeenCalled();
	});

	test('does not backfill an untitled thread on mount', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });
		mockModule.setMessages(openingExchange);

		renderConversationWithRefresh({ titles: false });
		await tick();
		await tick();

		expect(generateTitleMock).not.toHaveBeenCalled();
		expect(threadsGetMock).not.toHaveBeenCalled();
	});
});

describe('Conversation titles toggled after mount', () => {
	test('setTitles(false) before the run settles suppresses the title request', async () => {
		threadsGetMock.mockResolvedValue({ metadata: {} });
		const { ctx } = renderWithCtx();
		await tick();

		ctx.setTitles(false);
		mockModule.setIsLoading(true);
		await tick();
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(false);
		await tick();
		await tick();

		expect(generateTitleMock).not.toHaveBeenCalled();
	});
});

describe('<LangGraph threadList={false}>', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	// The real provider and client over a stubbed `fetch`: mount, then a run that settles with an
	// untitled opening exchange, so the list loads, refreshes after the run and after the title.
	async function requestsOfAMountARunAndATitle(threadList?: boolean) {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const path = new URL(input instanceof Request ? input.url : input).pathname;
			// A list for the thread search and the thread's runs (read as the mount opens busy).
			const body = /\/(search|runs)$/.test(path)
				? []
				: path.endsWith('/titles')
					? { title: 'T' }
					: {};
			return new Response(JSON.stringify(body), {
				headers: { 'Content-Type': 'application/json' }
			});
		});
		vi.stubGlobal('fetch', fetchMock);
		// Calls through: only records that the run's settle and the written title reached the list.
		const refresh = vi.spyOn(ThreadListState.prototype, 'refresh');
		mockModule.setMessages(openingExchange);
		mockModule.setIsLoading(true);
		render(LangGraphSurfaceHost, {
			props: { url: 'http://backend.test', token: 'tok', assistantId: 'a-1', threadList }
		});
		// The conversation is mounted (its composer shows), then the run settles.
		await screen.findByRole('textbox');
		mockModule.setIsLoading(false);
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
		const paths = () => fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname);
		const searches = () => paths().filter((path) => path === '/threads/search').length;
		return { paths, searches };
	}

	test('by default, the list searches at start, after the run and after the title', async () => {
		const { paths, searches } = await requestsOfAMountARunAndATitle();
		expect(paths()).toContain('/titles');
		// Three: the first page at start, the refresh after the run, the refresh after the title.
		await waitFor(() => expect(searches()).toBeGreaterThanOrEqual(3));
	});

	test('sends no thread search at start, after the run or after the title', async () => {
		const { paths, searches } = await requestsOfAMountARunAndATitle(false);
		expect(paths()).toContain('/titles');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(searches()).toBe(0);
	});
});
