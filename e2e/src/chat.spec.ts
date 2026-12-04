import { randomUUID } from 'node:crypto';
import { test, expect } from './fixtures/test';
import { authenticateUser } from './fixtures/auth';
import {
	LANGGRAPH_CONFIG,
	getBearerToken,
	gotoFreshThread,
	makeAuthenticatedRequest
} from './fixtures/backend';
import { fakeRuns } from './fixtures/fakeRun';
import type { Page } from '@playwright/test';
import { AppPage, ChatPage } from './pages';

// Opt this file out of fullyParallel. Every test here now starts on its own fresh thread
// (gotoFreshThread), so none of them share LangGraph thread state; serial mode is kept as
// a safeguard. It used to be load-bearing: when tests went through `/chat`, which reuses the
// most recent idle thread per user, the edit/branch tests could rewind a shared thread's
// head while the cancellation test polled `/threads/{id}/state`, failing its positive guard
// nondeterministically.
test.describe.configure({ mode: 'default' });

/** How often the page's thread stores a human message `content`, and the AI messages after it. */
async function stored(page: Page, content: string) {
	const threadId = new URL(page.url()).pathname.split('/').at(-1);
	const res = await makeAuthenticatedRequest(page, `/threads/${threadId}/state`);
	const messages = (await res.json()).values.messages as Array<{ type: string; content: unknown }>;
	const mine = (m: { type: string; content: unknown }) =>
		m.type === 'human' && String(m.content) === content;
	const after = messages.slice(messages.findLastIndex(mine) + 1);
	return {
		humans: messages.filter(mine).length,
		replies: after.filter((m) => m.type === 'ai').length
	};
}

test.describe('Sending', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		// Fresh thread, not `/chat`: these tests assert the AI echoes the sent text, and
		// `/chat` reuses the latest idle thread, whose persisted state (e.g. `phase: draft`,
		// for which the ai-mock answers `PHASE_VISIBLE: draft` whatever the prompt) can
		// change the reply. See fixtures/backend.ts#gotoFreshThread.
		await gotoFreshThread(page);
	});

	test('user can send a message and receive an AI response', async ({ page, chat }) => {
		const message = `Hello ${randomUUID()}`;
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');

		await chat.expectAiReply(message);
		// The input kept focus through the run: the next message can be typed straight away.
		await expect(chat.textInput).toBeFocused();
		await page.keyboard.type('Next');
		await expect(chat.textInput).toHaveValue('Next');
	});

	test('clicking the Send button submits the message without a native form navigation', async ({
		page,
		chat
	}) => {
		const message = `Click send ${randomUUID()}`;
		await chat.textInput.fill(message);
		await chat.sendButton.click();

		await expect(chat.userMessage(message)).toBeVisible();

		// Wait for the run to finish so the URL check below runs after any buggy native-submit
		// navigation would have happened.
		await chat.expectAiReply(message);

		// The form must not fall through to a native GET submission (?message=...).
		await expect(page).not.toHaveURL(/[?&]message=/);
	});

	test('blank input sends nothing; the next real message starts exactly one run', async ({
		page,
		chat
	}) => {
		// `ConversationApi.submit` sends any text it is given: the composer is the guard.
		let runRequests = 0;
		page.on('request', (request) => {
			if (new URL(request.url()).pathname.endsWith('/commands')) runRequests++;
		});

		await chat.textInput.fill('   ');
		await expect(chat.sendButton).toBeDisabled();
		await chat.textInput.press('Enter');

		const message = `After blank ${randomUUID()}`;
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');
		await chat.expectAiReply(message);

		await expect(chat.userMessages).toHaveCount(1);
		expect(runRequests).toBe(1);
	});

	test('a send refused before the run starts goes back ahead of a draft and shows the error card', async ({
		page,
		chat
	}) => {
		// The refusal waits until a draft is typed: the input stays enabled during the run.
		let refuse!: () => void;
		const drafted = new Promise<void>((resolve) => (refuse = resolve));
		await page.route(
			'**/threads/*/commands',
			async (route) => {
				await drafted;
				await route.fulfill({
					status: 401,
					contentType: 'application/json',
					body: JSON.stringify({ detail: 'Unauthorized' })
				});
			},
			{ times: 1 }
		);

		const message = `Refused ${randomUUID()}`;
		const draft = `Draft ${randomUUID()}`;
		const sent = page.waitForRequest('**/threads/*/commands');
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');
		await sent;
		await chat.textInput.pressSequentially(draft);
		refuse();

		// The localized default text, never the raw `HTTP 401 {...}`.
		const errorCard = page.getByTestId('chat-error');
		await expect(errorCard).toContainText('Something went wrong. Try again.');
		await expect(errorCard).not.toContainText('401');
		// The refused text goes back as its own paragraph, ahead of the draft.
		await expect(chat.textInput).toHaveValue(`${message}\n\n${draft}`);
		await expect(chat.userMessage(message)).toHaveCount(0);

		// The default `Conversation` composition passes a retry handler, so Retry shows. The
		// route refuses only once, so a retry gets through: the refused text leaves the composer
		// and the draft stays.
		await errorCard.getByRole('button', { name: 'Retry' }).click();
		await chat.expectAiReply(message);
		await expect(errorCard).toHaveCount(0);
		await expect(chat.textInput).toHaveValue(draft);
		await expect(chat.userMessage(message)).toHaveCount(1);
		await expect.poll(() => stored(page, message)).toEqual({ humans: 1, replies: 1 });
	});

	test("a send the backend's run input check refuses shows the error card and keeps the text", async ({
		page,
		chat
	}) => {
		// The request goes to the real backend, with a configurable key it refuses: its answer is
		// a protocol error envelope (HTTP 200), not an HTTP error.
		await page.route(
			'**/threads/*/commands',
			(route) => {
				const command = route.request().postDataJSON();
				command.params.config.configurable.user_id = 'someone-else';
				return route.continue({ postData: JSON.stringify(command) });
			},
			{ times: 1 }
		);
		const refusal = page.waitForResponse((res) => res.url().endsWith('/commands'));

		const message = `Refused by the backend ${randomUUID()}`;
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');

		expect(await (await refusal).json()).toMatchObject({
			type: 'error',
			error: 'invalid_argument'
		});
		await expect(page.getByTestId('chat-error')).toContainText('Something went wrong. Try again.');
		await expect(chat.textInput).toHaveValue(message);
		await expect(chat.userMessage(message)).toHaveCount(0);
	});

	test('a run that fails after the server stored the message keeps the message, not the text', async ({
		page,
		chat
	}) => {
		// The run's `values` carry the message, so it is the server's: it stays in the list and
		// the composer stays empty.
		const runs = await fakeRuns(page, (sent) => ({
			first: [
				{ method: 'values', data: { messages: [{ type: 'human', ...sent }] } },
				{ method: 'lifecycle', data: { event: 'failed', error: 'Boom' } }
			]
		}));

		const message = `Created then failed ${randomUUID()}`;
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');

		await expect(page.getByTestId('chat-error')).toBeVisible();
		await expect(chat.userMessage(message)).toHaveCount(1);
		await expect(chat.textInput).toHaveValue('');
		await runs.close();
	});
});

test.describe('Retry resends with the same message id', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		await gotoFreshThread(page);
	});

	/**
	 * Sends `message` with the first `run.start` going through `handler`, which leaves it stored
	 * without an answer and the error card shown; runs `repair`, then Retry. The thread must then
	 * hold the message once, with a reply.
	 */
	async function failStoredThenRetry(
		page: Page,
		chat: ChatPage,
		message: string,
		handler: Parameters<Page['route']>[1],
		repair = async () => {}
	) {
		await page.route('**/threads/*/commands', handler, { times: 1 });
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');
		await expect(page.getByTestId('chat-error')).toBeVisible();
		await expect.poll(() => stored(page, message)).toEqual({ humans: 1, replies: 0 });
		await repair();
		await page.getByTestId('chat-error').getByRole('button', { name: 'Retry' }).click();
		await chat.expectAiReply(message);
		await expect(chat.userMessage(message)).toHaveCount(1);
		await expect.poll(() => stored(page, message)).toEqual({ humans: 1, replies: 1 });
	}

	test('after a run that failed once the server stored the message', async ({ page, chat }) => {
		// A phase the graph refuses, stored with the message: the run fails after storing it.
		const badPhase: Parameters<Page['route']>[1] = (route) => {
			const command = route.request().postDataJSON();
			command.params.input.phase = 'no-such-phase';
			return route.continue({ postData: JSON.stringify(command) });
		};
		// Then a state-only run writes a valid phase, as the phase field does.
		const repair = async () => {
			const threadId = new URL(page.url()).pathname.split('/').at(-1);
			const fix = await page.request.post(
				`${LANGGRAPH_CONFIG.apiUrl}/threads/${threadId}/runs/wait`,
				{
					headers: { Authorization: `Bearer ${await getBearerToken(page)}` },
					data: {
						assistant_id: 'chat',
						input: { phase: 'research' },
						config: { configurable: { state_only_submit: true } }
					}
				}
			);
			expect(fix.ok()).toBeTruthy();
		};
		await failStoredThenRetry(page, chat, `Stored then failed ${randomUUID()}`, badPhase, repair);
	});

	test('after a send whose response was lost', async ({ page, chat }) => {
		// The server stores the message (a state-only run: no answer yet); the page gets a 502.
		await failStoredThenRetry(page, chat, `Response lost ${randomUUID()}`, async (route) => {
			const command = route.request().postDataJSON();
			command.params.config.configurable.state_only_submit = true;
			await route.fetch({ postData: JSON.stringify(command) });
			await route.fulfill({ status: 502, body: 'Bad gateway' });
		});
		await expect(chat.textInput).toHaveValue('');
	});

	test('after a run that failed after a tool call', async ({ page, chat }) => {
		// The server stores the question, a tool call and its result, and the run fails before the
		// model answers. A state-only run with that input stands in for it; the page gets a 502.
		// Retry resends the question with its id, so the tool result stays last.
		const message = `Tool then failed ${randomUUID()}`;
		const threadId = new URL(page.url()).pathname.split('/').at(-1);
		const types = async () => {
			const res = await makeAuthenticatedRequest(page, `/threads/${threadId}/state`);
			// Before the run's first checkpoint the state has no messages yet: an empty list, so
			// the poll keeps waiting.
			const messages = (await res.json()).values.messages as
				| Array<{ type: string; content: unknown; tool_calls?: unknown[] }>
				| undefined;
			return (messages ?? []).map((m) =>
				m.type === 'human' && String(m.content) === message
					? 'question'
					: m.type === 'ai' && m.tool_calls?.length
						? 'tool call'
						: m.type
			);
		};
		await page.route(
			'**/threads/*/commands',
			async (route) => {
				const command = route.request().postDataJSON();
				const [question] = command.params.input.messages;
				command.params.input.messages = [
					question,
					{
						type: 'ai',
						content: '',
						id: randomUUID(),
						tool_calls: [{ id: 'call_e2e', name: 'get_weather', args: { city: 'London' } }]
					},
					{
						type: 'tool',
						content: 'Sunny',
						name: 'get_weather',
						tool_call_id: 'call_e2e',
						id: randomUUID()
					}
				];
				command.params.config.configurable.state_only_submit = true;
				await route.fetch({ postData: JSON.stringify(command) });
				await expect.poll(types).toEqual(['question', 'tool call', 'tool']);
				await expect
					.poll(async () => {
						const res = await makeAuthenticatedRequest(page, `/threads/${threadId}/runs`);
						const runs = (await res.json()) as Array<{ status: string }>;
						return runs.length > 0 && runs.every((run) => run.status === 'success');
					})
					.toBe(true);
				await route.fulfill({ status: 502, body: 'Bad gateway' });
			},
			{ times: 1 }
		);
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');
		await expect(page.getByTestId('chat-error')).toBeVisible();

		await page.getByTestId('chat-error').getByRole('button', { name: 'Retry' }).click();
		await chat.expectAiReply(message);
		await expect(chat.userMessage(message)).toHaveCount(1);
		await expect.poll(types).toEqual(['question', 'tool call', 'tool', 'ai']);
	});
});

test.describe('History load', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
	});

	test('a thread shows its stored messages after a reload; the composer waits for them', async ({
		page,
		chat
	}) => {
		const threadId = await gotoFreshThread(page);
		const message = `Stored ${randomUUID()}`;
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');
		await chat.expectAiReply(message);

		let releaseHistory!: () => void;
		const historyGate = new Promise<void>((resolve) => (releaseHistory = resolve));
		await page.route(`${LANGGRAPH_CONFIG.apiUrl}/threads/${threadId}/state`, async (route) => {
			await historyGate;
			await route.continue();
		});
		await page.reload();
		await expect(chat.historyLoading).toBeVisible();
		await expect(chat.textInput).toBeDisabled();
		await expect(chat.sendButton).toBeDisabled();

		releaseHistory();
		await expect(chat.userMessage(message)).toBeVisible();
		await expect(chat.aiMessage(message)).toBeVisible();
		await expect(chat.textInput).toBeEnabled();
	});
});

test.describe('Runs outlive the page', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		await gotoFreshThread(page);
	});

	async function runStatuses(page: Page, threadId: string): Promise<string[]> {
		const res = await makeAuthenticatedRequest(page, `/threads/${threadId}/runs`);
		expect(res.ok()).toBeTruthy();
		return ((await res.json()) as Array<{ status: string }>).map((run) => run.status);
	}

	/**
	 * Starts a ~13 s echo (see 'Streaming') and waits for its head, then checks on the server that
	 * the run is still going, so the step that follows happens mid-run. Returns the echo's tail.
	 */
	async function startLongReply(page: Page, chat: ChatPage, threadId: string): Promise<string> {
		const testInput = Array.from({ length: 8 }, () => randomUUID().replace(/-/g, '')).join('');
		await chat.textInput.fill(testInput);
		await chat.textInput.press('Enter');
		await expect(chat.aiMessage(testInput.slice(0, 20))).toBeVisible({ timeout: 30_000 });
		expect(await runStatuses(page, threadId)).toEqual(['running']);
		return testInput.slice(-20);
	}

	const currentThread = (page: Page) => new URL(page.url()).pathname.split('/').at(-1)!;

	test('reloading mid-reply shows the reply, then the chat goes on', async ({ page, chat }) => {
		test.setTimeout(90_000);
		const tail = await startLongReply(page, chat, currentThread(page));

		await page.reload();

		// The page joins the run again from the thread's state: busy until the reply is whole.
		await expect(chat.stopButton).toBeVisible();
		await chat.expectAiReply(tail, { timeout: 45_000 });

		const next = `After the reload ${randomUUID()}`;
		await chat.textInput.fill(next);
		await chat.textInput.press('Enter');
		await chat.expectAiReply(next);
	});

	test('coming back to a conversation before its run ends shows the reply', async ({
		page,
		chat,
		sidebar
	}) => {
		test.setTimeout(90_000);
		const threadId = currentThread(page);
		const tail = await startLongReply(page, chat, threadId);

		await sidebar.newChatButton.click();
		await page.waitForURL((url) => !url.pathname.endsWith(threadId));
		expect(await runStatuses(page, threadId)).toEqual(['running']);
		await sidebar.threadLink(threadId).click();
		await page.waitForURL((url) => url.pathname.endsWith(threadId));

		await expect(chat.stopButton).toBeVisible();
		await chat.expectAiReply(tail, { timeout: 45_000 });
	});

	test('a second page on the same thread follows a run that is going', async ({ page, chat }) => {
		test.setTimeout(90_000);
		const tail = await startLongReply(page, chat, currentThread(page));

		// Same browser context: the same signed-in user, and no state from the first page.
		const second = await page.context().newPage();
		await second.goto(page.url());
		await second.waitForSelector('body.started');
		const other = new ChatPage(new AppPage(second));

		await expect(other.aiMessage(tail)).toHaveCount(0);
		await expect(other.stopButton).toBeVisible();
		await other.expectAiReply(tail, { timeout: 45_000 });
		await chat.expectAiReply(tail);
		await second.close();
	});

	test('Stop on the run joined after a reload cancels it on the server', async ({ page, chat }) => {
		test.setTimeout(90_000);
		const threadId = currentThread(page);
		await startLongReply(page, chat, threadId);

		await page.reload();
		await expect(chat.stopButton).toBeVisible();
		const cancel = page.waitForRequest(
			(request) =>
				request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/cancel'),
			{ timeout: 10_000 }
		);
		await chat.stopButton.click();
		await cancel;

		await expect(chat.sendButton).toBeVisible();
		await expect(async () => {
			expect(await runStatuses(page, threadId)).toEqual(['interrupted']);
		}).toPass({ timeout: 15_000 });
	});

	test('Stop before the run id arrived cancels the run on the server', async ({ page, chat }) => {
		test.setTimeout(90_000);
		const threadId = currentThread(page);
		// `run.start` reaches the server; its answer, with the run id, is held until after Stop.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(
			'**/threads/*/commands',
			async (route) => {
				const response = await route.fetch();
				await held;
				await route.fulfill({ response });
			},
			{ times: 1 }
		);
		const testInput = Array.from({ length: 8 }, () => randomUUID().replace(/-/g, '')).join('');
		await chat.textInput.fill(testInput);
		await chat.textInput.press('Enter');
		await expect.poll(() => runStatuses(page, threadId)).toEqual(['running']);

		await chat.stopButton.click();
		await expect(chat.sendButton).toBeVisible();
		const cancel = page.waitForRequest(
			(request) =>
				request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/cancel'),
			{ timeout: 10_000 }
		);
		release();
		await cancel;

		await expect(async () => {
			expect(await runStatuses(page, threadId)).toEqual(['interrupted']);
		}).toPass({ timeout: 15_000 });
	});

	test('leaving mid-run does not cancel the run', async ({ page, chat, sidebar }) => {
		test.setTimeout(90_000);
		const threadId = currentThread(page);
		const tail = await startLongReply(page, chat, threadId);

		// Client-side navigation unmounts the conversation, which disposes its stream.
		await sidebar.newChatButton.click();
		await page.waitForURL((url) => !url.pathname.endsWith(threadId));

		await expect(async () => {
			expect(await runStatuses(page, threadId)).toEqual(['success']);
		}).toPass({ timeout: 45_000 });

		await sidebar.threadLink(threadId).click();
		await expect(chat.aiMessage(tail)).toBeVisible();
	});
});

test.describe('A thread whose last run failed', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		await gotoFreshThread(page);
	});

	/**
	 * Sends `message` with a phase the graph refuses: the run fails after the server stored the
	 * message, and leaves a checkpoint with nodes left to run, which the stream opens as busy.
	 */
	async function failRun(page: Page, chat: ChatPage, message: string) {
		await page.route(
			'**/threads/*/commands',
			(route) => {
				const command = route.request().postDataJSON();
				command.params.input.phase = 'no-such-phase';
				return route.continue({ postData: JSON.stringify(command) });
			},
			{ times: 1 }
		);
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');
		await expect(page.getByTestId('chat-error')).toBeVisible();
		const threadId = new URL(page.url()).pathname.split('/').at(-1);
		await expect
			.poll(async () => {
				const res = await makeAuthenticatedRequest(page, `/threads/${threadId}/runs`);
				return ((await res.json()) as Array<{ status: string }>).map((run) => run.status);
			})
			.toEqual(['error']);
	}

	/** Holds the page's read of the thread's runs until the returned function is called. */
	async function holdRunsRead(page: Page) {
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(
			(url) => url.pathname.endsWith('/runs'),
			async (route) => {
				await held;
				await route.continue();
			}
		);
		return release;
	}

	test('opens idle once the server has no replay of the run', async ({ page, chat }) => {
		const message = `Failed, replay gone ${randomUUID()}`;
		await failRun(page, chat, message);

		// The server's replay of the run is gone (a restart, or its buffer expired): its event
		// stream sends nothing, and stays open.
		let streamed = false;
		await page.route(`${LANGGRAPH_CONFIG.apiUrl}/threads/*/stream/events`, () => {
			streamed = true;
		});
		const releaseRuns = await holdRunsRead(page);
		await page.reload();

		// Busy, following a run the server will never end, until the runs read answers.
		await expect(chat.userMessage(message)).toBeVisible();
		await expect(chat.stopButton).toBeVisible();
		await expect.poll(() => streamed).toBe(true);
		releaseRuns();
		await expect(chat.sendButton).toBeVisible();
		await expect(
			page.getByTestId('chat-error').getByRole('button', { name: 'Retry' })
		).toBeVisible();
	});

	test('shows the failure after a reload; Retry answers the message', async ({ page, chat }) => {
		const message = `Failed, then reloaded ${randomUUID()}`;
		await failRun(page, chat, message);

		// The first runs read answers as if the run still went, and only then does the stream
		// replay its failure. The read after the stream turned idle is held.
		let reads = 0;
		let releaseFirst!: () => void;
		const firstAnswered = new Promise<void>((resolve) => (releaseFirst = resolve));
		let releaseSecond!: () => void;
		const secondHeld = new Promise<void>((resolve) => (releaseSecond = resolve));
		await page.route(
			(url) => url.pathname.endsWith('/runs'),
			async (route) => {
				reads += 1;
				if (reads === 1) {
					const response = await route.fetch();
					const runs = (await response.json()) as Array<Record<string, unknown>>;
					await route.fulfill({
						response,
						json: runs.map((run) => ({ ...run, status: 'running' }))
					});
					return;
				}
				await secondHeld;
				await route.continue();
			}
		);
		page.on('requestfinished', (request) => {
			if (new URL(request.url()).pathname.endsWith('/runs')) releaseFirst();
		});
		await page.route(`${LANGGRAPH_CONFIG.apiUrl}/threads/*/stream/events`, async (route) => {
			await firstAnswered;
			await route.continue();
		});
		await page.reload();

		// The stream replayed the failure and turned idle, and sets no error for a run it joined.
		const errorCard = page.getByTestId('chat-error');
		await expect.poll(() => reads).toBe(2);
		await expect(chat.userMessage(message)).toBeVisible();
		await expect(chat.sendButton).toBeVisible();
		await expect(errorCard).toHaveCount(0);
		releaseSecond();
		await expect(errorCard).toBeVisible();

		// Retry starts a run without text; it also writes a phase the graph takes.
		let sent: unknown;
		await page.route(
			'**/threads/*/commands',
			(route) => {
				const command = route.request().postDataJSON();
				sent = command.params.input.messages;
				command.params.input.phase = 'research';
				return route.continue({ postData: JSON.stringify(command) });
			},
			{ times: 1 }
		);
		await errorCard.getByRole('button', { name: 'Retry' }).click();
		await expect(errorCard).toHaveCount(0);
		await chat.expectAiReply(message);
		expect(sent).toEqual([]);
	});
});

test.describe('Streaming', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		// Fresh thread — content-sensitive assertions, see fixtures/backend.ts#gotoFreshThread.
		await gotoFreshThread(page);
	});

	test('AI response streams into the UI incrementally, not only on completion', async ({
		chat
	}) => {
		// The mock echoes ~256 chars with a per-chunk delay (~13s total), which
		// doesn't fit the default 30s test timeout together with first-token latency.
		test.setTimeout(90_000);
		// Regression test: the backend wraps the react agent as a subgraph node, and
		// LangGraph only emits subgraph LLM token events when the client submits with
		// streamSubgraphs — without it the answer pops in whole at run completion.
		// The ai-mock echoes the input back chunk-by-chunk with a per-chunk delay,
		// giving a multi-second window in which partial AI output must be visible.
		// Distinct UUIDs (not one repeated) so the head and tail slices are
		// unique substrings — a repeated input would contain its own "tail" in
		// every repetition, making the mid-stream assertion below vacuous.
		const testInput = Array.from({ length: 8 }, () => randomUUID().replace(/-/g, '')).join('');
		const partialEcho = testInput.slice(0, 20);
		const tailEcho = testInput.slice(-20);

		await chat.textInput.fill(testInput);
		await chat.textInput.press('Enter');

		const aiWithPartial = chat.aiMessage(partialEcho);
		const aiWithTail = chat.aiMessage(tailEcho);

		// The echo's head must appear in an AI bubble mid-run: before its tail
		// exists and while Stop is still shown (run in flight). The
		// generous timeout only tolerates first-token latency (cold dev server);
		// incrementality itself is enforced by the two assertions that follow,
		// which must hold at whatever moment the partial first renders.
		await expect(aiWithPartial.first()).toBeVisible({ timeout: 30_000 });
		await expect(aiWithTail).toHaveCount(0);
		await expect(chat.stopButton).toBeVisible();

		// The run then completes normally: full echo present, Send back.
		await chat.expectAiReply(tailEcho, { timeout: 45_000 });
	});
});

test.describe('Edit message', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		// Fresh thread per test (not page.goto('/chat/')) — these assertions match on
		// message content/count, so they must not inherit another spec's idle thread
		// (and its persisted state, e.g. `phase`) via getOrCreateThread's latest-idle
		// reuse. See fixtures/backend.ts#gotoFreshThread for the full rationale.
		await gotoFreshThread(page);
	});

	test('edit button opens a textarea with original message text', async ({ page, chat }) => {
		await chat.textInput.fill('Hello');
		await chat.textInput.press('Enter');

		// Wait for the user message to appear
		const userMessageGroup = chat.userMessage('Hello');
		await expect(userMessageGroup).toBeVisible();

		// Hover to reveal the edit button and click it
		await userMessageGroup.hover();
		await userMessageGroup.getByTitle(/edit/i).click();

		// The edit textarea appears above the chat input, so it is nth(0)
		const editTextarea = page.getByRole('textbox').nth(0);
		await expect(editTextarea).toBeVisible();
		await expect(editTextarea).toHaveValue('Hello');
	});

	test('pressing Escape cancels editing', async ({ page, chat }) => {
		await chat.textInput.fill('Hello');
		await chat.textInput.press('Enter');

		const userMessageGroup = chat.userMessage('Hello');
		await expect(userMessageGroup).toBeVisible();

		await userMessageGroup.hover();
		await userMessageGroup.getByTitle(/edit/i).click();

		await page.keyboard.press('Escape');

		// Edit textarea is removed (the user bubble is back); only the chat input textbox remains
		await expect(userMessageGroup).toBeVisible();
		await expect(page.getByRole('textbox')).toHaveCount(1);
	});

	test('editing and submitting branches the conversation', async ({ page, chat }) => {
		const messageId = randomUUID();
		const originalQuestion = `First question ${messageId}`;
		const editedQuestion = `Edited question ${messageId}`;

		await chat.textInput.fill(originalQuestion);
		await chat.textInput.press('Enter');

		// Also waits for streaming to finish — edit button is disabled while streaming.
		await chat.expectAiReply(originalQuestion);

		// Edit the user message
		const userMessageGroup = chat.userMessage(originalQuestion);
		await userMessageGroup.hover();
		await userMessageGroup.getByTitle(/edit/i).click();

		const editTextarea = page.getByRole('textbox').nth(0);
		await editTextarea.fill(editedQuestion);
		await editTextarea.press('Enter');

		// Verify the edited prompt is shown and a response was regenerated for it: the mock
		// echoes its input, so the new branch's reply echoes the edited question, and the
		// original question's reply is no longer shown.
		await expect(chat.userMessage(editedQuestion)).toBeVisible();
		await chat.expectAiReply(editedQuestion);
		await expect(chat.aiMessage(originalQuestion)).toHaveCount(0);
	});
});

test.describe('Regenerate message', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		// Fresh thread per test — see rationale in the 'Edit message' describe above.
		await gotoFreshThread(page);
	});

	test('regenerating produces a new AI generation (not a checkpoint replay)', async ({
		page,
		chat
	}) => {
		// The echo mock makes regenerated content identical to the original, so the
		// only honest signal that the model actually re-ran is a NEW message id in
		// thread state. A checkpoint replay (the failure mode when the agent subgraph
		// has its own persistence) would return the cached message with the same id.
		const question = `Question ${randomUUID()}`;

		// Capture the Bearer token for direct API reads (same pattern as cancellation).
		let capturedToken: string | null = null;
		await page.route(`${LANGGRAPH_CONFIG.apiUrl}/**`, async (route) => {
			const authHeader = route.request().headers()['authorization'];
			if (authHeader?.startsWith('Bearer ')) {
				capturedToken = authHeader.substring(7);
			}
			await route.continue();
		});

		await chat.textInput.fill(question);
		await chat.textInput.press('Enter');

		// Also waits for streaming to finish — the regenerate button is unavailable while streaming.
		const aiMessage = await chat.expectAiReply(question);

		const threadId = new URL(page.url()).pathname.split('/').at(-1)!;
		// Guard against a route that never observed an authenticated request (e.g. request
		// timing changes) — fail with a clear message instead of a null-assertion crash below.
		expect(capturedToken, 'no authenticated request observed via page.route').toBeTruthy();
		const headers = { Authorization: `Bearer ${capturedToken!}` };

		// Read the AI message answering our unique question from committed thread state.
		const readAnswer = async () => {
			const res = await page.request.get(`${LANGGRAPH_CONFIG.apiUrl}/threads/${threadId}/state`, {
				headers
			});
			expect(res.ok()).toBeTruthy();
			const state = await res.json();
			const messages = (state.values?.messages ?? []) as Array<{
				type: string;
				id: string;
				content: unknown;
			}>;
			const questionIndex = messages.findIndex(
				(m) => m.type === 'human' && String(m.content).includes(question)
			);
			if (questionIndex < 0) return undefined;
			return messages.slice(questionIndex + 1).find((m) => m.type === 'ai');
		};

		const before = await readAnswer();
		expect(before).toBeTruthy();

		await aiMessage.hover();
		await aiMessage.getByTitle(/regenerate/i).click();

		// Poll until the branched head shows a different AI message id.
		const deadline = Date.now() + 15_000;
		let after = before;
		while (Date.now() < deadline) {
			after = await readAnswer();
			if (after && after.id !== before!.id) break;
			await page.waitForTimeout(200);
		}
		expect(after?.id, 'regenerate must produce a new AI message id').not.toBe(before!.id);

		// The UI settles with a visible answer and Send back.
		await chat.expectAiReply(question);
	});
});

test.describe('Copy message', () => {
	test.beforeEach(async ({ page, context }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await authenticateUser(page);
		// Fresh thread per test — see rationale in the 'Edit message' describe above.
		await gotoFreshThread(page);
	});

	test('copying an AI message puts its text on the clipboard and confirms it', async ({
		page,
		chat
	}) => {
		const question = `Question ${randomUUID()}`;
		await chat.textInput.fill(question);
		await chat.textInput.press('Enter');
		const aiMessage = await chat.expectAiReply(question);

		await aiMessage.hover();
		const copy = aiMessage.locator('button[name="copy"]');
		await copy.click();

		await expect(page.locator('[data-slot="tooltip-content"]')).toContainText('Copied');
		expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(question);
	});
});

test.describe('Cancellation', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		// Fresh thread per test — see rationale in the 'Edit message' describe above.
		await gotoFreshThread(page);
	});

	/**
	 * Sends a long echo, waits for its head, and clicks Stop. Returns the sent text and the
	 * partial reply.
	 */
	async function stopMidReply(chat: ChatPage) {
		// Long unique input — ai-mock echoes it back character-by-character with a
		// 10ms delay per chunk, giving a ~5s streaming window to click stop.
		const testInput = randomUUID().replace(/-/g, '').repeat(16); // ~512 hex chars
		const partialEcho = testInput.slice(0, 20); // First 20 chars to wait for

		await chat.textInput.fill(testInput);
		await chat.textInput.press('Enter');

		// Wait for the stop button to appear — confirms streaming is active.
		// The stop button only renders when isStreaming=true; the send button renders otherwise.
		await expect(chat.stopButton).toBeVisible();

		// Also confirm partial AI content has started arriving (the generous timeout only
		// tolerates first-token latency, as in the streaming test)
		const partialReply = chat.aiMessage(partialEcho);
		await expect(partialReply).toBeVisible({ timeout: 30_000 });

		await chat.stopButton.click();
		// is_streaming=false → Send back
		await expect(chat.sendButton).toBeVisible();
		return { testInput, partialReply };
	}

	test('user can cancel a running generation', async ({ page, chat }) => {
		const { testInput, partialReply } = await stopMidReply(chat);

		// The partial reply stays, labelled Stopped. The server never stored it, so it offers
		// no rating and no Regenerate. The question stays.
		await expect(partialReply).toBeVisible();
		await expect(partialReply.getByTestId('message-stopped')).toHaveText('Stopped');
		await partialReply.hover();
		await expect(partialReply.locator('button[name="copy"]')).toBeVisible();
		await expect(chat.feedbackButtons(partialReply).up).toHaveCount(0);
		await expect(chat.feedbackButtons(partialReply).down).toHaveCount(0);
		await expect(partialReply.getByTitle(/regenerate/i)).toHaveCount(0);
		await expect(chat.userMessage(testInput)).toBeVisible();

		// No error shown
		await expect(page.getByRole('alert')).not.toBeVisible();
	});

	test('a stopped reply is gone after a reload', async ({ page, chat }) => {
		const threadId = new URL(page.url()).pathname.split('/').at(-1)!;
		const { testInput, partialReply } = await stopMidReply(chat);
		await expect(partialReply).toBeVisible();

		// Once the run has ended on the server, so the reload doesn't join it again.
		await expect
			.poll(async () => {
				const res = await makeAuthenticatedRequest(page, `/threads/${threadId}/runs`);
				const runs = (await res.json()) as Array<{ status: string }>;
				return runs.some((run) => run.status === 'pending' || run.status === 'running');
			})
			.toBe(false);

		await page.reload();

		// The cancelled run never stored the partial reply, and the page's copy went with it.
		await expect(chat.userMessage(testInput)).toBeVisible();
		await expect(chat.textInput).toBeEnabled();
		await expect(partialReply).toHaveCount(0);
		await expect(chat.root.getByTestId('message-stopped')).toHaveCount(0);
	});

	test('a stopped reply is gone after the next send', async ({ chat }) => {
		const { partialReply } = await stopMidReply(chat);
		await expect(partialReply).toBeVisible();

		const next = `After the stop ${randomUUID()}`;
		await chat.textInput.fill(next);
		await chat.textInput.press('Enter');

		await expect(partialReply).toHaveCount(0);
		await chat.expectAiReply(next);
		await expect(chat.root.getByTestId('message-stopped')).toHaveCount(0);
	});

	test('cancelling a generation stops the run server-side (not just the stream)', async ({
		page,
		chat
	}) => {
		// The state-polling and quiescence-settling loops below can legitimately take
		// close to a minute on a cold run (first request against a freshly-started
		// backend), well beyond Playwright's 30s default test timeout.
		test.setTimeout(90_000);

		// Long unique input — ai-mock echoes it back with MOCK_STREAM_DELAY (50ms) per
		// chunk, giving a wide streaming window for the cancel to land server-side.
		const testInput = randomUUID().replace(/-/g, '').repeat(16); // ~512 hex chars
		const partialEcho = testInput.slice(0, 20); // Wait for these before stopping
		// tailEcho only appears in thread state if the LangGraph run ran to completion.
		const tailEcho = testInput.slice(-30);

		// Intercept LangGraph requests to capture the Bearer token before we need it
		// for direct API calls. Registered before the message is sent so the stream
		// request (which fires on Enter) is guaranteed to be intercepted.
		let capturedToken: string | null = null;
		await page.route(`${LANGGRAPH_CONFIG.apiUrl}/**`, async (route) => {
			const authHeader = route.request().headers()['authorization'];
			if (authHeader?.startsWith('Bearer ')) {
				capturedToken = authHeader.substring(7);
			}
			await route.continue();
		});

		await chat.textInput.fill(testInput);
		await chat.textInput.press('Enter');

		const stopButton = chat.stopButton;
		await expect(stopButton).toBeVisible();
		await expect(chat.aiMessage(partialEcho)).toBeVisible({ timeout: 30_000 });

		await stopButton.click();

		// Confirm client-side streaming has stopped
		await expect(chat.sendButton).toBeVisible();

		// By now streaming has started and stopped, so the token must be set
		expect(capturedToken).toBeTruthy();
		const threadId = new URL(page.url()).pathname.split('/').at(-1)!;
		const apiUrl = LANGGRAPH_CONFIG.apiUrl;
		const headers = { Authorization: `Bearer ${capturedToken!}` };

		// Poll until the run is no longer active (pending/running → success/interrupted/…).
		// This replaces the fixed waitForTimeout(4000): we wait exactly as long as needed.
		const deadline = Date.now() + 15_000;
		let isActive = true;
		while (Date.now() < deadline) {
			const runsRes = await page.request.get(`${apiUrl}/threads/${threadId}/runs`, { headers });
			expect(runsRes.ok()).toBeTruthy();
			const runs = (await runsRes.json()) as Array<{ status: string }>;
			isActive = runs.some((r) => r.status === 'pending' || r.status === 'running');
			if (!isActive) break;
			await page.waitForTimeout(200);
		}
		// Fail loudly if the deadline expired while the run was still active — otherwise
		// the state read below could race and the test would pass on incomplete data.
		expect(isActive).toBe(false);

		// Read the committed thread state directly — no page reload needed.
		type ThreadMessage = { type: string; content: unknown };
		async function readState(): Promise<ThreadMessage[] | undefined> {
			const stateRes = await page.request.get(`${apiUrl}/threads/${threadId}/state`, { headers });
			expect(stateRes.ok()).toBeTruthy();
			const state = await stateRes.json();
			return state.values?.messages as ThreadMessage[] | undefined;
		}

		// The inmem runtime flushes checkpoints asynchronously (dev persistence flush
		// loop), so the human message may land in state shortly AFTER the run goes
		// inactive. Poll instead of reading once to avoid racing the flush — 10s was
		// not always enough headroom on a cold run (freshly-started backend), so allow
		// up to 30s here.
		let messages: ThreadMessage[] | undefined;
		let hasOurMessage = false;
		const stateDeadline = Date.now() + 30_000;
		while (Date.now() < stateDeadline) {
			messages = await readState();

			// Positive guard: our human message must exist in state, confirming the run fired.
			// partialEcho is unique (randomUUID per run), so even if the thread has accumulated
			// history from prior test iterations, we'll find exactly our message.
			hasOurMessage =
				messages?.some((m) => m.type === 'human' && String(m.content).includes(partialEcho)) ??
				false;
			if (hasOurMessage) break;
			await page.waitForTimeout(300);
		}
		expect(hasOurMessage).toBe(true);

		// The human message landing does NOT mean the thread state has fully quiesced:
		// the cancelled run's AI-side flush is subject to the exact same async
		// persistence delay, so asserting absence right on the snapshot where the human
		// message FIRST appears is racy — a real cancellation regression could flush a
		// beat later and still slip past a same-snapshot check. Require quiescence
		// first: keep re-reading state until two consecutive reads are identical (a
		// fixed settle period alone isn't reliable, since flushes don't run on a fixed
		// schedule), THEN assert the negative on that settled snapshot.
		let settled = false;
		let previousSnapshot = JSON.stringify(messages);
		const quiescenceDeadline = Date.now() + 15_000;
		while (Date.now() < quiescenceDeadline) {
			await page.waitForTimeout(500);
			messages = await readState();
			const snapshot = JSON.stringify(messages);
			if (snapshot === previousSnapshot) {
				settled = true;
				break;
			}
			previousSnapshot = snapshot;
		}
		expect(settled).toBe(true);

		// Both assertions are made on the same settled snapshot: the positive guard
		// (human message present, confirming the run fired) and the main assertion
		// (the cancelled run must NOT have committed the full echo — tailEcho only
		// appears when the model node ran to completion before cancel landed).
		expect(
			messages?.some((m) => m.type === 'human' && String(m.content).includes(partialEcho))
		).toBe(true);
		const aiContent = (messages?.filter((m) => m.type === 'ai') ?? [])
			.map((m) => String(m.content))
			.join('');
		expect(aiContent).not.toContain(tailEcho);
	});
});

test.describe('History backlog rendering', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
	});

	/**
	 * A minimal `ThreadState` for the `/threads/{id}/state` endpoint, which the stream reads to
	 * load a thread. `next: []` marks it idle, so the stream opens no event stream for it.
	 */
	function buildThreadState(messages: unknown[]) {
		return {
			values: { messages },
			next: [],
			tasks: [],
			metadata: {},
			created_at: new Date(0).toISOString(),
			checkpoint: { thread_id: 'test-thread-id', checkpoint_ns: '', checkpoint_id: 'ckpt-1' },
			parent_checkpoint: null
		};
	}

	/**
	 * `count` alternating human/ai messages, as returned by the (mocked) thread-state
	 * endpoint. `convertThreadMessage` (apps/frontend/src/lib/langgraph/utils.ts) only reads
	 * `type`, `content`, and `id` for rendering; the extra fields mirror the shape real AI
	 * messages carry (see `historyAiMessage` in thinking.spec.ts).
	 */
	function backlogMessages(count: number) {
		return Array.from({ length: count }, (_, i) => {
			const content = `Message number ${i}`;
			const id = `msg-${i}`;
			return i % 2 === 0
				? { type: 'human', id, content, additional_kwargs: {}, response_metadata: {} }
				: {
						type: 'ai',
						id,
						content,
						additional_kwargs: {},
						response_metadata: {},
						tool_calls: [],
						invalid_tool_calls: []
					};
		});
	}

	test('a thread with 60 messages shows the loading skeleton, then reveals the newest 40 immediately and the rest in chunks, pinned to the bottom', async ({
		page,
		chat,
		sidebar
	}) => {
		// Target thread: its state will be mocked below. Left empty on the real backend —
		// the mocked `/state` response is the only source of its 60 messages.
		const threadA = await gotoFreshThread(page);
		// A second fresh thread to navigate through, so clicking threadA's sidebar row
		// below is a real navigation (not a no-op) that triggers the history refetch.
		await gotoFreshThread(page);
		// Let B's own on-mount history fetch (real, empty thread) settle before gating
		// A's endpoint — same ordering as sidebar.spec.ts's pending-state test.
		await expect(chat.historyLoading).toBeHidden();

		const messages = backlogMessages(60);

		let releaseHistory!: () => void;
		const historyGate = new Promise<void>((resolve) => (releaseHistory = resolve));
		await page.route(`${LANGGRAPH_CONFIG.apiUrl}/threads/${threadA}/state`, async (route) => {
			await historyGate;
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify(buildThreadState(messages))
			});
		});

		await sidebar.threadLink(threadA).click();

		await expect(sidebar.threadLink(threadA)).toHaveAttribute('data-pending', 'true');
		await expect(chat.historyLoading).toBeVisible();

		releaseHistory();

		// First flush: only the newest WINDOW_CHUNK_SIZE (40) messages render synchronously
		// (see ChatMessages.svelte), so the newest message is visible as soon as the
		// skeleton clears.
		await expect(page.getByText('Message number 59')).toBeVisible();
		await expect(chat.historyLoading).toBeHidden();

		// The rest reveal in rAF-chained chunks of 40 — well under a second, comfortably
		// inside the default expect timeout, so no explicit wait is needed beyond retrying.
		await expect(page.getByText('Message number 0')).toBeVisible();
		await expect(page.getByText(/^Message number \d+$/)).toHaveCount(60);

		// Scroll stays pinned to the bottom through the chunked reveal (rAF-batched
		// instant scrolls in ScrollableContainer). Selector matches the overflow container
		// established in thinking.spec.ts: `div.overflow-y-auto` (tag-scoped) uniquely
		// identifies Chat's own message-list container, distinct from the outer `<main>`
		// (also `overflow-y-auto`, but not a `<div>`) and ChatInput's textarea.
		const scrollContainer = page.locator('div.overflow-y-auto').first();
		await expect(async () => {
			const gap = await scrollContainer.evaluate(
				(el) => el.scrollHeight - el.scrollTop - el.clientHeight
			);
			expect(gap).toBeLessThan(150);
		}).toPass();

		// The sidebar row is not left pending once history has loaded.
		await expect(sidebar.threadLink(threadA)).not.toHaveAttribute('data-pending', 'true');
	});
});
