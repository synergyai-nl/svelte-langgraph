import { randomUUID } from 'node:crypto';
import { test, expect } from './fixtures/test';
import { authenticateUser } from './fixtures/auth';
import { gotoFreshThread, makeAuthenticatedRequest } from './fixtures/backend';

/**
 * Phase state-sync E2E tests.
 *
 * The phase dropdown (data-testid="state-field-phase") is rendered by StateField
 * once the assistant schema loads.  Changing it submits a state-only LangGraph run
 * (no message, no LLM call) via stream.submit.  The backend entry router applies
 * the phase and exits.  The AI can also change phase via the `change_phase` tool;
 * the update reaches stream.values when the agent node completes its superstep
 * (root-level `values` events are per OUTER superstep — without streamSubgraphs
 * the tool's update is not visible mid-generation).
 *
 * Each test gets its own freshly created thread (see gotoFreshThread, shared with
 * other specs via fixtures/backend.ts), so these tests no longer share backend
 * thread state with each other or with other spec files. Serial mode is kept as
 * a belt-and-suspenders safeguard against any future same-file thread sharing,
 * though it is not currently load-bearing.
 */
test.describe.configure({ mode: 'serial' });

test.describe('Phase state-sync', () => {
	test.beforeEach(async ({ page }) => {
		await authenticateUser(page);
		await gotoFreshThread(page);
	});

	test('manual phase change is state-only and persists', async ({ page, chat }) => {
		// Wait for schema to load — the phase wrapper only renders once schema is available.
		await expect(chat.phaseWrapper).toBeVisible({ timeout: 15000 });
		await expect(chat.phaseSelect).toBeVisible();

		// Wait for the thread history to load before we interact.
		await expect(chat.textInput).toBeEnabled({ timeout: 15000 });

		// Pick a target phase that differs from the current value so the change event fires.
		const currentValue = await chat.phaseSelect.inputValue();
		const targetValue = currentValue === 'draft' ? 'research' : 'draft';

		// Snapshot the rendered message count before the phase change.
		const countBefore = await chat.messages.count();

		// Change the phase — this triggers a state-only run (entry router, no LLM call).
		await chat.phaseSelect.selectOption(targetValue);

		// Optimistic update: dropdown reflects the new value immediately.
		await expect(chat.phaseSelect).toHaveValue(targetValue);

		// Send back in place of Stop is the reliable "run finished" signal (matches the house
		// style in chat.spec.ts — no fixed sleeps). Only once it resolves do we know the
		// state-only run has fully completed, so only then is it safe to assert that it
		// did NOT produce any chat message.
		await expect(chat.sendButton).toBeVisible({ timeout: 15000 });
		expect(await chat.messages.count()).toBe(countBefore);

		// Reload to verify the server committed the phase (not just an optimistic value).
		await page.reload();
		await expect(chat.phaseWrapper).toBeVisible({ timeout: 15000 });
		await expect(chat.phaseSelect).toHaveValue(targetValue);
	});

	test('phase is visible to the model', async ({ chat }) => {
		// Wait for the schema and the thread history.
		await expect(chat.phaseWrapper).toBeVisible({ timeout: 15000 });
		await expect(chat.textInput).toBeEnabled({ timeout: 15000 });

		// Set phase to "draft" and wait for the state-only run to commit.
		await chat.phaseSelect.selectOption('draft');
		await expect(chat.phaseSelect).toHaveValue('draft');
		// Wait for stream.isLoading → false (state-only run complete, server committed phase).
		await expect(chat.sendButton).toBeVisible({ timeout: 15000 });

		// Send a unique message to avoid matching any cached content.
		// Avoid "Please switch to the review phase" — that triggers the tool-call mock.
		const uniqueId = randomUUID();
		await chat.textInput.fill(`What phase are we in? ${uniqueId}`);
		await chat.textInput.press('Enter');

		// The backend system message at offset 1 is "Current phase: draft".
		// The ai-mock matches that and replies "PHASE_VISIBLE: draft"; the run then finishes cleanly.
		await chat.expectAiReply('PHASE_VISIBLE: draft', { timeout: 20000 });
	});

	test('AI-driven phase change updates the dropdown live', async ({ chat }) => {
		// Wait for the schema and the thread history.
		await expect(chat.phaseWrapper).toBeVisible({ timeout: 15000 });
		await expect(chat.textInput).toBeEnabled({ timeout: 15000 });

		// Set phase to "research" first so the AI-driven change to "review" is observable.
		await chat.phaseSelect.selectOption('research');
		await expect(chat.phaseSelect).toHaveValue('research');
		await expect(chat.sendButton).toBeVisible({ timeout: 15000 });

		// Send the exact trigger message — the ai-mock responds with change_phase("review").
		await chat.textInput.fill('Please switch to the review phase');
		await chat.textInput.press('Enter');

		// The change_phase tool updates graph state; the update lands in stream.values
		// when the agent node's superstep completes (effectively at run end — root
		// `values` events don't surface subgraph progress mid-generation).
		await expect(chat.phaseSelect).toHaveValue('review', { timeout: 20000 });

		// Run completes normally with an AI message after the tool call (echoed user text from
		// the follow-up LLM call) and Send back (streaming did not stall).
		await chat.expectAiReply('Please switch to the review phase', { timeout: 20000 });
	});

	test('AI-driven parallel phase changes: last write wins', async ({ page, chat }) => {
		// Wait for the schema and the thread history.
		await expect(chat.phaseWrapper).toBeVisible({ timeout: 15000 });
		await expect(chat.textInput).toBeEnabled({ timeout: 15000 });

		// Set a known starting phase so the AI-driven change is observable.
		await chat.phaseSelect.selectOption('research');
		await expect(chat.phaseSelect).toHaveValue('research');
		await expect(chat.sendButton).toBeVisible({ timeout: 15000 });

		// The ai-mock answers this exact text with TWO change_phase tool calls in
		// one assistant message (draft, then review) -- the parallel-tool-call
		// hazard the `last_value` reducer fixes.
		await chat.textInput.fill('Please switch to draft then review');
		await chat.textInput.press('Enter');

		// Both writes land in the same superstep; the LAST must win, and the run
		// must not die with InvalidUpdateError.
		await expect(chat.phaseSelect).toHaveValue('review', { timeout: 20000 });

		// Run completed normally: the follow-up LLM call's echo is shown and Send is back
		// (not stalled/errored).
		await chat.expectAiReply('Please switch to draft then review', { timeout: 20000 });

		// Server actually committed "review" (not "draft", not a wedged thread).
		await page.reload();
		await expect(chat.phaseWrapper).toBeVisible({ timeout: 15000 });
		await expect(chat.phaseSelect).toHaveValue('review');
	});

	test('Retry after a refused phase write writes the phase again, and sends nothing', async ({
		page,
		chat
	}) => {
		const threadId = new URL(page.url()).pathname.split('/').at(-1);
		await expect(chat.phaseWrapper).toBeVisible({ timeout: 15000 });
		await expect(chat.textInput).toBeEnabled({ timeout: 15000 });

		// A chat send first, answered: before the fix, Retry repeated it instead of the write.
		const message = `Before the write ${randomUUID()}`;
		await chat.textInput.fill(message);
		await chat.textInput.press('Enter');
		await chat.expectAiReply(message);

		// The write's run.start is refused with a 502; later run.starts are recorded.
		const runInputs: unknown[] = [];
		let refused = false;
		await page.route('**/threads/*/commands', (route) => {
			const command = route.request().postDataJSON();
			if (command?.method !== 'run.start') return route.continue();
			if (!refused) {
				refused = true;
				return route.fulfill({ status: 502, body: 'Bad gateway' });
			}
			runInputs.push(command.params.input);
			return route.continue();
		});

		const currentValue = await chat.phaseSelect.inputValue();
		const targetValue = currentValue === 'draft' ? 'research' : 'draft';
		await chat.phaseSelect.selectOption(targetValue);

		const errorCard = page.getByTestId('chat-error');
		await expect(errorCard).toBeVisible();
		await errorCard.getByRole('button', { name: 'Retry' }).click();

		await expect(errorCard).toHaveCount(0);
		await expect(chat.phaseSelect).toHaveValue(targetValue);
		await expect.poll(() => runInputs).toEqual([{ phase: targetValue }]);
		await expect(chat.sendButton).toBeVisible({ timeout: 15000 });

		// Stored: the new phase, and still the one message with its one reply (no model run).
		const state = async () => {
			const res = await makeAuthenticatedRequest(page, `/threads/${threadId}/state`);
			const values = (await res.json()).values as {
				phase?: string;
				messages: Array<{ type: string }>;
			};
			const count = (type: string) => values.messages.filter((m) => m.type === type).length;
			return { phase: values.phase, humans: count('human'), replies: count('ai') };
		};
		await expect.poll(state).toEqual({ phase: targetValue, humans: 1, replies: 1 });
	});
});
