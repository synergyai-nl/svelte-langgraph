export type FeedbackScore = 'up' | 'down';

export interface BaseMessage {
	type: string;
	text: string;
	id: string;
}

export interface AIMessage extends BaseMessage {
	type: 'ai';
	thinking?: string;
	/** Carries the producing run the backend stamps on, so /feedback can
	 *  score its trace. Absent while streaming and on pre-stamp answers. */
	rateable?: boolean;
	/** A reply the user stopped before it finished. Client-only: the server never
	 *  stored it, and the next action clears it. */
	stopped?: boolean;
	/** The tools this message calls, when it calls any. A call's answer is the `ToolMessage`
	 *  whose `id` is the call's `id`. Ids and names only: arguments can be large and arrive with
	 *  the answer, as its `payload`. */
	toolCalls?: { id: string; name: string }[];
}

export interface UserMessage extends BaseMessage {
	type: 'user';
}

export interface ToolMessage extends BaseMessage {
	type: 'tool';
	tool_name: string;
	payload?: Record<string, unknown>;
	status?: 'success' | 'error';
}

export type Message = AIMessage | UserMessage | ToolMessage;

export interface ThreadValues {
	messages?: Record<string, unknown>[];
	[key: string]: unknown;
}
