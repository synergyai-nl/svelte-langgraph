import { vi } from 'vitest';
import type { AppClient } from '#lib/svelte-langgraph-client/index.ts';
import { LangGraphContext } from '../langGraphContext.svelte.js';

/**
 * A minimal client double: `assistants.getSchemas` resolves to a null schema so
 * `createStateSync` degrades gracefully (no state-sync UI) — matching the old `Chat` test
 * fixtures' `mockClient`. Spread `overrides` in to add `threads.get`/`threads.update`/etc. for
 * tests that need them (see title-mirroring tests).
 */
export function makeMockClient(overrides: Record<string, unknown> = {}): AppClient {
	return {
		assistants: { getSchemas: vi.fn().mockResolvedValue({ state_schema: null }) },
		generateTitle: vi.fn().mockResolvedValue({ title: null }),
		// `Conversation` reads the thread's runs when its history load ends busy; by default the
		// read never answers, so the stream stays as the test set it.
		runs: { list: vi.fn(() => new Promise(() => {})) },
		...overrides
	} as unknown as AppClient;
}

/**
 * Builds a real `LangGraphContext`, pre-populated via its public setters — the same object a test
 * can then pass to `LangGraphHost` as `ctx`, and spy on (`vi.spyOn(ctx.threadList, 'refresh')`,
 * `vi.spyOn(ctx, 'setThreadLoading')`, ...) *before* the host mounts anything.
 */
export function makeContext(
	options: {
		client?: AppClient;
		assistantId?: string;
		titles?: boolean;
	} = {}
): LangGraphContext {
	const ctx = new LangGraphContext();
	if (options.client) ctx.setClient(options.client, 'chat');
	if (options.assistantId !== undefined) ctx.setAssistantId(options.assistantId);
	if (options.titles !== undefined) ctx.setTitles(options.titles);
	return ctx;
}
