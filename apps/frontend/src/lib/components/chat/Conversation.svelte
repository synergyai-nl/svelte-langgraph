<script lang="ts" module>
	import { getContext, setContext } from 'svelte';
	import type { Message, SchemaStatus, FieldBinding } from '#lib/svelte-langgraph-client/index.ts';

	/**
	 * The reactive surface `Conversation` hands to its `children` and `empty` snippets (and sets
	 * as `ConversationContext` for deep-tree consumers). Everything the component's own default
	 * composition reads is on here too — see the template below — so a caller replacing that
	 * composition wholesale via `children` has everything needed to build its own. A caller that
	 * only wants different empty-thread content (e.g. `ChatSurface`'s `Suggestions`) should pass
	 * `empty` instead of copying the default composition into `children`.
	 */
	export interface ConversationApi {
		/** Render-ready messages for the current thread. */
		messages: Message[];
		/** Current composer input text. */
		input: string;
		setInput: (value: string) => void;
		/** A run is actively streaming (submit/edit/regenerate in flight). */
		isLoading: boolean;
		/** The thread's history is still being fetched/reconnected. */
		isThreadLoading: boolean;
		/** `true` once the thread has any messages, is loading, or has a generation error. */
		chatStarted: boolean;
		/** `false` while the in-flight run's final AI answer hasn't started yet (still "thinking"). */
		finalAnswerStarted: boolean;
		/**
		 * Current (non-cancellation) generation error, if any. With no action taken yet, it can be a
		 * run that failed before or at mount (a thread whose last run failed).
		 */
		error: Error | null;
		/**
		 * Start a run. With `text`, sends it as a new user message, whatever it is: guard blank input
		 * in the UI (`MessageComposer` does). No-op while `isLoading` or `isThreadLoading`. Clears
		 * `input`. When the run ends before the client sees the server echo the message (a send
		 * refused with a 401, or stopped first), the message leaves the list and the text goes back
		 * into `input`, ahead of a draft typed meanwhile (as its own paragraph).
		 *
		 * Without `text`, starts a run with no human message (`{ messages: [] }`), for an agent that
		 * speaks first or a backend that answers the last human message again. No-op while
		 * `isLoading` or `isThreadLoading`. Adds no message and leaves `input` alone; a failure
		 * lands in `error`, as with text.
		 */
		submit: (text?: string) => void;
		/**
		 * Repeat the action that failed: a send, an edit, a regenerate, a run without text, or a
		 * field write (`sync.field(name).set(v)`, with the same value). A sent message goes again
		 * with its first id: the server replaces a message of the same id, so a message it stored
		 * already is not stored twice. When a refused send's text was put back in the composer,
		 * Retry sends it only while it is unchanged (the whole input, or its first paragraph ahead
		 * of a draft): it takes the text out and leaves the draft. If the user changed it, Retry
		 * clears the error and leaves `input` as it is. For a run that failed before or at mount,
		 * Retry starts a run without text. `undefined` while no action failed (a failed history
		 * load).
		 */
		retry: (() => void) | undefined;
		/** Stop the in-flight run and cancel it on the server, also a run joined at mount. */
		stop: () => void;
		/**
		 * Branch-edit a past user message. Resolves `false` when it couldn't: a run is going, or no
		 * checkpoint to fork from was found (then `error` says why). Resolves `true` once the run
		 * has started.
		 */
		edit: (message: Message, newText: string) => Promise<boolean>;
		/** Regenerate this AI response. Without a checkpoint to fork from, sets `error` instead. */
		regenerate: (message: Message) => void;
		/** State-sync bindings (`sync.field(name)`) for this thread — see `createStateSync`. */
		sync: { readonly schema: SchemaStatus; field(name: string): FieldBinding };
	}

	const CONVERSATION_KEY = Symbol.for('slg-conversation');

	/** Read the nearest `Conversation`'s api, or `undefined` outside one. */
	export function useConversation(): ConversationApi | undefined {
		return getContext(CONVERSATION_KEY);
	}
</script>

<script lang="ts">
	import { useChannelEffect, useMessageMetadata, useStream } from '@langchain/svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import {
		convertThreadMessage,
		type AIMessage,
		toolCallArgs,
		findForkPoint,
		isCancellationError,
		createStateSync,
		createThreadTitler,
		type FeedbackScore,
		type ThreadValues,
		type ToolMessage
	} from '#lib/svelte-langgraph-client/index.ts';
	import MessageComposer from './MessageComposer.svelte';
	import MessagesList from './MessagesList.svelte';
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import StateField from './StateField.svelte';
	import { useLangGraph } from './langGraphContext.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		threadId: string;
		/** Replaces the entire default composition (phase bar, message list, composer). */
		children?: Snippet<[ConversationApi]>;
		/**
		 * Rendered by the default composition in place of the message list while the thread is
		 * bare (`!api.chatStarted`, history loaded) — the phase bar and composer stay. Ignored
		 * when `children` is given. `Conversation` renders nothing there itself.
		 */
		empty?: Snippet<[ConversationApi]>;
	}

	let { threadId, children, empty }: Props = $props();

	const ctx = useLangGraph('Conversation');

	// Read once, at init — `useStream` (below) captures its options once too, so a client or
	// assistant that only becomes available later can't be picked up mid-mount anyway. Callers
	// (`ChatSurface`, routes) are responsible for not mounting `Conversation` — or for
	// remounting it via `{#key threadId}` — until the provider has resolved both, exactly as
	// `Chat.svelte`'s callers guarded on `{#if assistantId && client}`. Captured into `const`s
	// so they stay definitely-typed inside the closures declared further down this file.
	if (!ctx.client || !ctx.assistantId) {
		throw new Error(
			'<Conversation> was mounted before its <LangGraph> provider resolved a client and assistantId.'
		);
	}
	const langGraphClient = ctx.client;
	const assistantId = ctx.assistantId;

	const stream = useStream({
		client: langGraphClient,
		assistantId,
		threadId,
		onCreated: ({ runId }) => runCreated(runId),
		onCompleted: ({ runId }) => {
			if (started && runId !== undefined && runId === started.id) started.ended = true;
		}
	});

	// `useMessageMetadata` reads the metadata of one message id, which a getter supplies: point
	// it at an id, then read `current`. Reading it inside a `$derived` tracks the metadata.
	let metadataId: string | undefined;
	const metadata = useMessageMetadata(stream, () => metadataId);
	function metadataOf(id: string) {
		metadataId = id;
		return metadata.current;
	}

	// Ids of messages whose stored copy carries the run id the backend stamps on an answer, which
	// makes it rateable. The stream keeps showing its streamed copy of an answer (its content
	// differs in shape from the stored one), so the stamp is read from the server's `values`.
	const stampedIds = new SvelteSet<string>();
	// Ids a server `values` event carried, so the server stored them. The stream marks a sent
	// message `failed` when its run ends before the echo, and keeps that status when the echo
	// comes later: the failure can reach the client first, on the lifecycle stream, while the
	// echo is still on its way on the content stream.
	const echoedIds = new SvelteSet<string>();
	// The last plain send whose text went back into the composer (see `submitHumanMessage`).
	let restoredSend: { id: string; text: string } | undefined;
	// `bufferSize: 1`: each `values` event is a full state, and only the newest is needed (the
	// projection's default keeps 4096 for the life of the mount).
	useChannelEffect(stream, ['values'], {
		bufferSize: 1,
		onEvent(event) {
			for (const message of (event.params.data as ThreadValues).messages ?? []) {
				if (typeof message.id !== 'string') continue;
				echoedIds.add(message.id);
				const metadata = message.response_metadata as { run_id?: unknown } | undefined;
				if (typeof metadata?.run_id === 'string') stampedIds.add(message.id);
			}
			// The echo came after all: the message is the server's, so its text leaves the composer
			// (a draft stays).
			if (restoredSend && echoedIds.has(restoredSend.id)) {
				takeRestored();
				restoredSend = undefined;
				// A Retry that only cleared the error is offered again: it now resends this message.
				// Not over a failure that came since (a field write).
				if (dismissed && !failed) failed = dismissed;
				dismissed = undefined;
			}
		}
	});

	// A field write goes through `run`, so a failed write shows its own error and Retry repeats it.
	// It is not a chat action: it leaves the chat's error, stopped replies and AI count alone.
	const sync = createStateSync({
		stream: {
			get values() {
				return stream.values;
			},
			submit: (input, options) => run({ kind: 'write', input, options }, input, options)
		},
		client: langGraphClient,
		assistantId
	});

	let current_input = $state('');
	// An action Retry can repeat. An edit and a regenerate keep their message, and their fork
	// point once read. Whether a send's text is in the composer is `restoredSend`.
	type SubmitInput = Parameters<typeof stream.submit>[0];
	type SubmitOptions = NonNullable<Parameters<typeof stream.submit>[1]>;
	type Write = Parameters<Parameters<typeof createStateSync>[0]['stream']['submit']>;
	type Action =
		| { kind: 'send'; text: string; id: string }
		| { kind: 'edit'; message: Message; text: string; id: string; forkFrom?: string }
		| { kind: 'regenerate'; message: Message; forkFrom?: string }
		| { kind: 'run' }
		| { kind: 'write'; input: Write[0]; options: Write[1] };
	// Whether a chat action started on this mount (see `generationError`).
	let actionStarted = $state(false);
	let aiMessageCountAtSubmit = $state(0);

	function mapMessages(msgs: typeof stream.messages): Message[] {
		const argsById = new SvelteMap<string, Record<string, unknown>>();
		const result: Message[] = [];

		for (const msg of msgs) {
			// The stream shows a sent message at once and marks it `failed` when its run ended
			// before the client saw the server echo it (a send refused with a 401, a run stopped
			// that early): leave it out. A response lost after the server stored the message looks
			// the same and hides a stored message until a remount; Retry (the Retry issue #444) resends
			// with the same message id, so the server merges it instead of storing it twice.
			if (msg.id && !echoedIds.has(msg.id) && metadataOf(msg.id)?.optimisticStatus === 'failed')
				continue;
			const m = msg as unknown as Record<string, unknown>;

			if (m.type === 'ai' || m.type === 'AIMessageChunk') {
				for (const [id, args] of toolCallArgs(m)) argsById.set(id, args);
			}

			try {
				const normalized = m.type === 'AIMessageChunk' ? { ...m, type: 'ai' } : m;
				const converted = convertThreadMessage(normalized);
				if (converted.type === 'tool') {
					(converted as ToolMessage).payload = argsById.get(converted.id);
				} else if (converted.type === 'ai' && stampedIds.has(converted.id)) {
					converted.rateable = true;
				}
				result.push(converted);
			} catch {
				// Skip unconvertible messages (e.g. unexpected types during streaming)
			}
		}

		return result;
	}

	// `stream.stop()` drops every message of the run that hasn't finished streaming, so a
	// stopped reply would leave the screen at once. The current turn's AI messages are kept here
	// at Stop and shown, marked stopped, while the stream no longer has them. The server never
	// stored them: the next action clears this, and a remount (reload, thread switch) starts empty.
	let stoppedReplies = $state.raw<AIMessage[]>([]);

	// A reply the stream keeps at Stop, as it was then, shown marked stopped in its place, also
	// when later chunks reach the stream, until the next chat action (see `stopGeneration`).
	let stoppedInPlace = $state.raw<AIMessage>();
	// The AI messages shown when the last chat action started.
	let repliesAtAction = new Set<string>();

	function withStoppedReplies(converted: Message[]): Message[] {
		if (stoppedReplies.length === 0 && !stoppedInPlace) return converted;
		const ids = new Set(converted.map((m) => m.id));
		const gone = stoppedReplies.filter((m) => !ids.has(m.id));
		const shown = converted.map((m) =>
			m.id === stoppedInPlace?.id ? { ...stoppedInPlace, stopped: true } : m
		);
		return [...shown, ...gone.map((m): AIMessage => ({ ...m, stopped: true }))];
	}

	let messages = $derived(withStoppedReplies(mapMessages(stream.messages)));

	// The last action that failed, and why: its run failed (the submit's `onError`), its submit
	// threw before the run started, or its fork-point read failed or found no checkpoint. Each
	// action names itself, so the error shown and what Retry repeats come from one record. A
	// queued run reports through its own `onError` when it runs, after its submit resolved.
	// Cleared when the next chat action starts; a field write replaces it only when it fails.
	let failed = $state.raw<{ action: Action; error: Error }>();
	// The failure Retry cleared without sending (the user changed the text put back), kept for a
	// late echo of that send.
	let dismissed: typeof failed;
	const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

	// Every submit goes through here. Resolves `false` when the submit threw before its run
	// started. A stopped run reports no error (the SDK skips `onError` on abort); a run the server
	// cancelled is not a failure either.
	async function run(action: Action, input: SubmitInput, options?: SubmitOptions) {
		const onError = (error: unknown) => {
			if (!isCancellationError(error)) failed = { action, error: asError(error) };
		};
		// A write while a run goes is queued, and dispatched later: it is not tracked.
		const record =
			action.kind !== 'write' || !stream.isLoading
				? { chat: action.kind !== 'write', ended: false, stopRequested: false }
				: null;
		if (record) started = record;
		try {
			await stream.submit(input, { ...options, onError });
			return true;
		} catch (error) {
			// It failed before `run.start`: no id will come.
			if (record && started === record) started = undefined;
			onError(error);
			return false;
		}
	}

	// The run started here: its id once `run.start` answers, and whether Stop was pressed before
	// that. The stream had no id to cancel then, so the cancel goes once the id comes (the
	// Stop-before-run-id issue #487); the stream reports the id also after Stop. One record: the
	// next run started here replaces it, and a field write queued behind the stopped run and
	// dispatched before its id arrives can take that cancel.
	//
	// `chat` and `ended` serve the issue on Stop after opening a thread with earlier runs #491:
	// the stream can take a replayed end of an earlier run for the end of the one it just
	// started, report that run ended (`onCompleted`), and forget its id while the run goes on.
	// Its Stop then cancels nothing and keeps the reply, so Stop cancels a chat action's run
	// here, and marks its reply stopped. Remove with the SDK fix (lifecycle events matched to the
	// submitted run by run id).
	let started: { chat: boolean; id?: string; ended: boolean; stopRequested: boolean } | undefined;
	function runCreated(runId: string) {
		// Another run's id (a field write queued behind this one): this record is done with.
		if (started?.id !== undefined && started.id !== runId) started = undefined;
		if (!started || started.id !== undefined) return;
		started.id = runId;
		if (started.stopRequested) cancelRun(runId);
	}

	// `stream.error` holds the last run's failure whoever started it, and a queued write that
	// runs later resets it. It shows only until a chat action starts on this mount: then it is a
	// failed history load, with nothing to repeat.
	let generationError = $derived(
		failed?.error ??
			(!actionStarted && stream.error != null && !isCancellationError(stream.error)
				? asError(stream.error)
				: null)
	);

	let chat_started = $derived(messages.length > 0 || stream.isLoading || generationError != null);
	let final_answer_started = $derived(
		!stream.isLoading || messages.filter((m) => m.type === 'ai').length > aiMessageCountAtSubmit
	);

	// Every chat action that starts a run calls this first (a field write does not): it clears the
	// stopped replies and the last failure, then counts the AI messages, so `final_answer_started`
	// waits for a new one. The stopped replies go first: counted, they would make it wait for one
	// reply too many.
	function beginAction() {
		stoppedReplies = [];
		stoppedInPlace = undefined;
		failed = undefined;
		dismissed = undefined;
		// From here the stream follows this action's run; Stop no longer cancels the joined ones.
		joinedRuns = [];
		actionStarted = true;
		aiMessageCountAtSubmit = messages.filter((m) => m.type === 'ai').length;
		repliesAtAction = new Set(messages.filter((m) => m.type === 'ai').map((m) => m.id));
	}

	// `stream.submit` resolves once the run settles, with a failure passed to its `onError`; it
	// rejects only when it fails before the run starts (setting up the thread), before the message
	// shows.
	// Resolves the message's id when the client saw no echo of it (see `mapMessages`), which then
	// left the list, or when the submit rejected; `undefined` otherwise.
	async function send(action: Action, text: string, forkFrom: string | undefined, id: string) {
		const started = await run(
			action,
			{ messages: [{ type: 'human', content: text, id }] },
			{ forkFrom }
		);
		if (!started) return id;
		return !echoedIds.has(id) && metadataOf(id)?.optimisticStatus === 'failed' ? id : undefined;
	}

	// A send with no echo (refused, or stopped before the echo) would lose the text: it always
	// goes back into the composer, as its own paragraph ahead of a draft typed meanwhile. A
	// whitespace-only draft is replaced. This can land while the user types: the caret moves, and
	// the next keystroke can go into the restored text. Sending the merged input sends one new
	// message with a new id; if the server did store the first text (its echo comes late), both
	// are kept. An edit only hides its message, which leaves the old branch shown; its text is
	// not put back.
	async function submitHumanMessage(text: string, id: string = crypto.randomUUID()) {
		beginAction();
		restoredSend = undefined;
		const unechoed = await send({ kind: 'send', text, id }, text, undefined, id);
		if (unechoed) {
			current_input = current_input.trim() ? `${text}\n\n${current_input}` : text;
			restoredSend = { id: unechoed, text };
		}
	}

	// Takes the text `submitHumanMessage` put back out of the composer, if it is still there
	// unchanged: the whole input, or its first paragraph ahead of a draft (the draft stays).
	// Returns whether it did. A draft that starts with the same text and a blank line counts as
	// the put-back text; that is the same text.
	function takeRestored() {
		if (!restoredSend) return false;
		const { text } = restoredSend;
		if (current_input === text) current_input = '';
		else if (current_input.startsWith(`${text}\n\n`))
			current_input = current_input.slice(text.length + 2).trim();
		else return false;
		return true;
	}

	function submitInput(text?: string) {
		if (text === undefined) {
			submitWithoutMessage();
			return;
		}
		if (stream.isLoading || stream.isThreadLoading) return;
		current_input = '';
		// Sending the text a refused send put back, unchanged, is a Retry: the same id.
		void submitHumanMessage(text, restoredSend?.text === text ? restoredSend.id : undefined);
	}

	function submitWithoutMessage() {
		if (stream.isLoading || stream.isThreadLoading) return;
		beginAction();
		void run({ kind: 'run' }, { messages: [] });
	}

	// Repeats the failed action. A send whose text is not in the composer (the server stored it,
	// or its echo came later) is resent as is. A send whose text is still put back, unchanged, is
	// taken out and resent with the same id; a draft stays. If the user changed that text, Retry
	// only clears the error. A field write is written again, as a write: no chat action starts.
	function retry() {
		const action = failed?.action;
		if (!action || stream.isLoading || stream.isThreadLoading) return;
		if (action.kind === 'write') {
			failed = undefined;
			void run(action, action.input, action.options);
		} else if (action.kind === 'run') submitWithoutMessage();
		else if (action.kind === 'regenerate') void handleRegenerate(action.message, action.forkFrom);
		else if (action.kind === 'edit')
			void handleEdit(action.message, action.text, action.id, action.forkFrom);
		else if (restoredSend?.id !== action.id) void submitHumanMessage(action.text, action.id);
		else if (takeRestored()) void submitHumanMessage(action.text, action.id);
		else {
			dismissed = failed;
			failed = undefined;
		}
	}

	// Keeps the AI messages after the last user message: the replies of the run being stopped.
	// The stream cancels only a run it started, so the runs it joined at mount are cancelled here
	// (the joined-run Stop issue #483), pending ones too: Stop stops the conversation. A Stop on
	// the joined run before the lookup answered leaves the cancel to the lookup; a send before it
	// answers leaves the joined run going.
	function stopGeneration() {
		if (stream.isLoading) {
			const lastUser = messages.findLastIndex((m) => m.type === 'user');
			stoppedReplies = messages.slice(lastUser + 1).filter((m): m is AIMessage => m.type === 'ai');
			if (!actionStarted) stoppedWhileLooking = true;
			// Only when the stream reported this run ended while it still shows it going (#491):
			// on the normal Stop path the stream cancels the run itself.
			if (started?.chat && started.ended && started.id !== undefined) {
				cancelRun(started.id);
				started = undefined;
				// The run's newest reply, if it has one yet: one not shown when the action started,
				// and not one the server stored already (a tool call whose tool is running).
				const reply = messages.findLast(
					(m): m is AIMessage =>
						m.type === 'ai' && !repliesAtAction.has(m.id) && !echoedIds.has(m.id)
				);
				if (reply) stoppedInPlace = reply;
			}
		}
		void stream.stop();
		if (started && started.id === undefined) started.stopRequested = true;
		cancelJoinedRuns();
	}

	// A failed cancel is ignored, as the stream ignores it for its own runs (a server may answer
	// 404 for a run that ended, the ended-run cancel issue #291).
	function cancelRun(runId: string) {
		void langGraphClient.runs.cancel(threadId, runId).catch(() => {});
	}

	// So is the cancel of a joined run that ended before a later Stop: the ids stay until a chat
	// action starts, as a pending one may go on after the first.
	function cancelJoinedRuns() {
		for (const runId of joinedRuns) cancelRun(runId);
	}

	// The stream opens a thread whose checkpoint has nodes left to run as busy, and waits for its
	// run to end. A failed or cancelled run leaves such a checkpoint too, and once the server's
	// replay of that run is gone nothing ends the wait (the busy-for-good issue #482). So when the
	// history load ends busy, one read of the thread's runs: the runs going are the ones the stream
	// joined; with none going, the stream stops waiting. With `stream.stop()`, not
	// `stopGeneration`: no reply is marked stopped. A failed read leaves the stream as it was.
	// Once the joined runs ended, a second read says whether one failed (`checkJoinedRuns`).
	let joinedRuns: string[] = [];
	let lookedUp = false;
	// Stop on the joined run while the read is out: the read cancels what it finds.
	let stoppedWhileLooking = false;
	const lookup = new AbortController();
	onDestroy(() => lookup.abort());

	$effect(() => {
		if (stream.isThreadLoading || lookedUp) return;
		lookedUp = true;
		if (stream.isLoading) untrack(() => void lookUpJoinedRuns());
	});

	async function readRuns() {
		try {
			return await langGraphClient.runs.list(threadId, { signal: lookup.signal });
		} catch (error) {
			if (!lookup.signal.aborted) console.warn("Could not read the thread's runs", error);
		}
	}
	const isGoing = (status: string) => status === 'running' || status === 'pending';
	const isFailed = (status?: string) => status === 'error' || status === 'timeout';

	async function lookUpJoinedRuns() {
		stoppedWhileLooking = false;
		const runs = await readRuns();
		// A chat action started meanwhile: the stream follows that run now.
		if (!runs || actionStarted) return;
		const going = runs.filter((run) => isGoing(run.status)).map((run) => run.run_id);
		joinedRuns = going;
		if (stoppedWhileLooking) {
			cancelJoinedRuns();
			return;
		}
		if (going.length > 0) {
			// They ended meanwhile: no end to wait for.
			if (!stream.isLoading) void checkJoinedRuns();
			return;
		}
		// None going: the newest run (the list comes newest first) has ended.
		if (isFailed(runs[0]?.status)) showJoinedFailure();
		if (stream.isLoading) void stream.stop();
	}

	// The runs joined at mount ended: did one fail? Read once, judging only those runs, not one
	// started since (a field write queued behind them); the read only decides the card. With one
	// of them still going (a pending one after the first), it shows none.
	let judged = false;
	async function checkJoinedRuns() {
		judged = true;
		const ids = joinedRuns;
		const runs = (await readRuns())?.filter((run) => ids.includes(run.run_id));
		if (!runs || actionStarted || runs.some((run) => isGoing(run.status))) return;
		if (runs.some((run) => isFailed(run.status))) showJoinedFailure();
	}

	// A failed run the stream joined shows as a failed run without text, which Retry starts (the
	// joined-run failure issue #484): a joined run's failed lifecycle event does not set the
	// stream's `error`, and the server's stored status is there also when the run's replay is
	// gone. Not over an error shown.
	function showJoinedFailure() {
		if (generationError == null)
			failed = { action: { kind: 'run' }, error: new Error('The run failed') };
	}

	// Forking from this checkpoint replaces the message onwards. The stream's own
	// `parentCheckpointId` metadata is not used: a Python LangGraph server's `checkpoints`
	// events lack the fields it reads, and after a history load it gives every message the
	// newest checkpoint's parent.
	// A failed history read, or no fork point (the message is not on the current branch), shows
	// as the action's failure (Retry repeats the action) and starts nothing.
	async function forkPoint(message: Message, action: Action): Promise<string | undefined> {
		failed = undefined;
		try {
			const forkFrom = await findForkPoint(langGraphClient, threadId, message.id);
			if (forkFrom) return forkFrom;
			failed = { action, error: new Error(`No checkpoint to fork from for message ${message.id}`) };
		} catch (error) {
			failed = { action, error: asError(error) };
		}
		return undefined;
	}

	// Retry passes the fork point read before, if any: after a stored edit, the message it
	// edited is no longer on the current branch, so a second read would find none.
	async function handleEdit(
		message: Message,
		newText: string,
		id: string = crypto.randomUUID(),
		known?: string
	): Promise<boolean> {
		if (stream.isLoading) return false;
		const action = { kind: 'edit', message, text: newText, id } as const;
		const forkFrom = known ?? (await forkPoint(message, action));
		if (!forkFrom || stream.isLoading) return false;
		beginAction();
		void send({ ...action, forkFrom }, newText, forkFrom, id);
		return true;
	}

	async function handleRegenerate(message: Message, known?: string) {
		if (stream.isLoading) return;
		const forkFrom = known ?? (await forkPoint(message, { kind: 'regenerate', message }));
		if (!forkFrom || stream.isLoading) return;
		beginAction();
		void run({ kind: 'regenerate', message, forkFrom }, undefined, { forkFrom });
	}

	function rateMessage(message: Message, type: FeedbackScore, comment?: string) {
		return langGraphClient.submitFeedback(threadId, message.id, type, comment);
	}

	// Nudge the sidebar's thread list once a run settles, so a freshly titled/updated/regenerated
	// thread moves to the top. Fires on the isLoading true→false edge — not on message-count
	// changes — so a same-length regenerate still refreshes. Safe against the initial history
	// fetch: `isLoading` reflects only an active run, never the separate history hydration
	// (`isThreadLoading`).
	//
	// This fires on every settle within the mount, including a stop()-cancelled or errored run
	// (both flip `isLoading` through the same finally as a successful completion) — a few extra
	// `threads.search` calls in exchange for correctness. Don't "optimize" this back to a
	// success-only check.
	let wasLoading = false;

	const titler = createThreadTitler({
		client: langGraphClient,
		threadId,
		onTitled: () => ctx.threadList.refresh()
	});
	onDestroy(() => titler.dispose());

	$effect(() => {
		const loading = stream.isLoading;
		const settled = wasLoading && !loading;
		wasLoading = loading;
		if (!settled) return;
		untrack(() => {
			ctx.threadList.refresh();
			// The titler awaits the response and cancels its request on unmount.
			// `<LangGraph titles={false}>`: the backend has no `/titles` route.
			if (ctx.titles) void titler.ensureThreadTitle(stream.messages);
			// The runs the stream joined ended: read them again (see `checkJoinedRuns`).
			if (joinedRuns.length > 0 && !judged && !actionStarted) void checkJoinedRuns();
		});
	});

	// Backfill on open: a pre-existing untitled thread with a complete opening exchange gets a
	// title without waiting for the next message (e.g. a tab closed before the first settle ran).
	let backfillAttempted = false;

	$effect(() => {
		if (stream.isThreadLoading || backfillAttempted) return;
		backfillAttempted = true;
		untrack(() => {
			if (ctx.titles) void titler.ensureThreadTitle(stream.messages);
		});
	});

	// Report history-loading state up so the sidebar can mark this thread's row as pending.
	// `threadId` is fixed per instance — callers remount `Conversation` via `{#key threadId}`.
	$effect(() => {
		ctx.setThreadLoading(threadId, stream.isThreadLoading);
	});

	onDestroy(() => ctx.setThreadLoading(threadId, false));

	const api: ConversationApi = {
		get messages() {
			return messages;
		},
		get input() {
			return current_input;
		},
		setInput(value: string) {
			current_input = value;
		},
		get isLoading() {
			return stream.isLoading;
		},
		get isThreadLoading() {
			return stream.isThreadLoading;
		},
		get chatStarted() {
			return chat_started;
		},
		get finalAnswerStarted() {
			return final_answer_started;
		},
		get error() {
			return generationError;
		},
		submit: submitInput,
		get retry() {
			return failed ? retry : undefined;
		},
		stop: stopGeneration,
		edit: (message, newText) => handleEdit(message, newText),
		regenerate: (message) => void handleRegenerate(message),
		sync
	};

	setContext(CONVERSATION_KEY, api);
</script>

{#if children}
	{@render children(api)}
{:else}
	<!--
		Default composition — deliberately expressed purely in terms of `api`, the same object
		handed to `children`, so a caller replacing this wholesale via `children` can build on
		the same surface. `Suggestions`/intro are NOT rendered here: unlike `Chat.svelte`, which
		mixed conversation mechanics with that app-content empty state, `Conversation` is the
		pure mechanics half. It only leaves the `empty` slot for that content — `ChatSurface` is
		the layer that fills it with Suggestions for a bare thread (SLG-133 PR 3), rather than
		copying this whole composition into `children` just to add one branch.
	-->
	<div class="flex h-full min-h-0 flex-col">
		<!-- Slim state-field bar — renders nothing when schema is unavailable (degraded mode) -->
		<div class="flex justify-end px-4 py-1">
			<StateField name="phase" field={api.sync.field('phase')} />
		</div>
		<div class="min-h-0 flex-1 overflow-y-auto pb-4" aria-busy={api.isThreadLoading}>
			{#if api.isThreadLoading}
				<div data-testid="chat-history-loading" class="mx-auto w-full max-w-4xl space-y-4 p-4">
					<p class="sr-only" role="status" aria-live="polite">{m.slg_chat_history_loading()}</p>
					<div class="bg-muted h-16 w-3/4 animate-pulse rounded-lg"></div>
					<div class="bg-muted h-16 w-full animate-pulse rounded-lg"></div>
					<div class="bg-muted h-16 w-1/2 animate-pulse rounded-lg"></div>
				</div>
			{:else if empty && !api.chatStarted}
				{@render empty(api)}
			{:else}
				<MessagesList
					messages={api.messages}
					finalAnswerStarted={api.finalAnswerStarted}
					isStreaming={api.isLoading}
					generationError={api.error}
					onRetryError={api.retry}
					onEdit={api.edit}
					onRegenerate={api.regenerate}
					onFeedback={rateMessage}
				/>
			{/if}
		</div>
		<MessageComposer
			bind:value={() => api.input, (v) => api.setInput(v)}
			isStreaming={api.isLoading}
			disabled={api.isThreadLoading}
			onSubmit={() => api.submit(api.input)}
			onStop={api.stop}
		/>
	</div>
{/if}
