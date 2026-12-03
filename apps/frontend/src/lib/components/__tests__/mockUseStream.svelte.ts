/**
 * Reactive mock state for `useStream` and `useMessageMetadata`, using Svelte 5 $state so that
 * components re-render when helpers mutate it in tests.
 */

// Loose function type for mock callbacks that don't care about their arguments
type AnyFn = (...args: unknown[]) => unknown;

export const mockStreamCallbacks: {
	submit: AnyFn;
	stop: () => void;
} = {
	submit: () => {},
	stop: () => {}
};

/** What `useMessageMetadata` reports for a message id. */
export interface MockMessageMetadata {
	optimisticStatus?: 'pending' | 'sent' | 'failed';
}

let _messages = $state<Record<string, unknown>[]>([]);
let _isLoading = $state(false);
let _isThreadLoading = $state(false);
let _error = $state<unknown>(null);
let _values = $state<Record<string, unknown>>({});
let _metadata = $state<Record<string, MockMessageMetadata>>({});
// Ids of messages still streaming (see `setUnfinished`). Not state: only `stop` reads it.
let _unfinished: string[] = [];

/** The options of a submit, as the SDK takes them. */
type SubmitOptions = { onError?: (error: unknown) => void; multitaskStrategy?: string } & Record<
	string,
	unknown
>;
// The submit whose run is going: `setError` reports to its `onError`, as the SDK does.
let _running: SubmitOptions | undefined;
// Submits made with `multitaskStrategy: 'enqueue'` while a run was going (see `setIsLoading`).
let _queue: Array<{ input: unknown; options: SubmitOptions }> = [];

/**
 * Like the SDK's `submit`: during a run, an `enqueue` submit is queued and resolves at once; it
 * runs once the run ends. Any other submit clears `error` and runs `mockStreamCallbacks.submit`
 * (without `onError`, and without the options when nothing else is left), and a failure set
 * with `setError` while it runs goes to its `onError` too.
 */
async function submit(input: unknown, options?: SubmitOptions) {
	if (_isLoading && options?.multitaskStrategy === 'enqueue') {
		_queue.push({ input, options });
		return;
	}
	const rest = { ...options };
	delete rest.onError;
	const passed = options === undefined || Object.keys(rest).length === 0 ? [] : [rest];
	_error = null;
	const running = options ?? {};
	_running = running;
	try {
		await mockStreamCallbacks.submit(input, ...passed);
	} finally {
		if (_running === running) _running = undefined;
	}
}

// As the SDK does once a run ends: the next queued submit runs, without its strategy.
function drainQueue() {
	setTimeout(() => {
		if (_isLoading) return;
		const head = _queue.shift();
		if (head) void submit(head.input, { ...head.options, multitaskStrategy: undefined });
	}, 0);
}

export const mockStream = {
	get messages() {
		return _messages;
	},
	get isLoading() {
		return _isLoading;
	},
	get isThreadLoading() {
		return _isThreadLoading;
	},
	get error() {
		return _error;
	},
	get values() {
		return _values;
	},
	get submit() {
		return submit;
	},
	// As the SDK's `stop()` does, drops the run's unfinished messages before it stops the run.
	get stop() {
		return () => {
			if (_isLoading) _messages = _messages.filter((m) => !_unfinished.includes(m.id as string));
			_unfinished = [];
			return mockStreamCallbacks.stop();
		};
	}
};

type ChannelEvent = { method: string; params: { data: unknown } };
// A plain list: the listeners are callbacks, not state a component renders.
const channelListeners: Array<(event: ChannelEvent) => void> = [];

/** Delivers a server `values` event to every `useChannelEffect` listener. */
export function emitValues(data: Record<string, unknown>) {
	for (const listener of channelListeners) listener({ method: 'values', params: { data } });
}

/**
 * Stand-ins for the `@langchain/svelte` composables `Conversation` uses besides `useStream`:
 * `useMessageMetadata` reads `setMetadata`'s entries, `useChannelEffect` gets `emitValues`'s events.
 */
export const mockSelectors = {
	useMessageMetadata(_stream: unknown, getId: () => string | undefined) {
		return {
			get current() {
				const id = getId();
				return id === undefined ? undefined : _metadata[id];
			}
		};
	},
	useChannelEffect(
		_stream: unknown,
		_channels: unknown,
		{ onEvent }: { onEvent: (event: ChannelEvent) => void }
	) {
		channelListeners.push(onEvent);
	}
};

export function setMetadata(id: string, metadata: MockMessageMetadata) {
	_metadata = { ..._metadata, [id]: metadata };
}

export function setMessages(msgs: Record<string, unknown>[]) {
	_messages = [...msgs];
}

/** Marks messages as still streaming: `stop()` drops them. Every other message has finished. */
export function setUnfinished(...ids: string[]) {
	_unfinished = ids;
}

/** Ending a run (`false`) runs the next queued submit, on the next macrotask. */
export function setIsLoading(val: boolean) {
	_isLoading = val;
	if (!val && _queue.length > 0) drainQueue();
}

export function setIsThreadLoading(val: boolean) {
	_isThreadLoading = val;
}

/** Sets `error`; during a submit's run, a failure also goes to that submit's `onError`. */
export function setError(err: unknown) {
	_error = err;
	if (err != null) _running?.onError?.(err);
}

export function setValues(vals: Record<string, unknown>) {
	_values = { ...vals };
}

export function resetMock() {
	_messages = [];
	_isLoading = false;
	_isThreadLoading = false;
	_error = null;
	_values = {};
	_metadata = {};
	_unfinished = [];
	_running = undefined;
	_queue = [];
	channelListeners.length = 0;
	mockStreamCallbacks.submit = () => {};
	mockStreamCallbacks.stop = () => {};
}
