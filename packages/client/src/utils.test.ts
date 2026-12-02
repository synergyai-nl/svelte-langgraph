import { describe, it, expect } from 'vitest';
import {
	convertThreadMessage,
	toolCallArgs,
	extractTextFromContent,
	extractThinkingFromContent
} from './utils';
import { InvalidData } from './errors';

describe('convertThreadMessage', () => {
	it('should convert human message to UserMessage', () => {
		const item = {
			type: 'human',
			content: 'Hello, AI!',
			id: 'user-msg-001'
		};

		const result = convertThreadMessage(item);

		expect(result).toEqual({
			type: 'user',
			text: 'Hello, AI!',
			id: 'user-msg-001'
		});
	});

	it('should convert ai message to AIMessage', () => {
		const item = {
			type: 'ai',
			content: 'Hello, human!',
			id: 'ai-msg-001'
		};

		const result = convertThreadMessage(item);

		expect(result).toEqual({
			type: 'ai',
			text: 'Hello, human!',
			id: 'ai-msg-001'
		});
	});

	it('marks an ai message rateable once the backend has stamped its run', () => {
		const stamped = { type: 'ai', content: 'Hi', id: 'ai-1', response_metadata: { run_id: 'r' } };

		expect(convertThreadMessage(stamped)).toMatchObject({ rateable: true });
		expect(convertThreadMessage({ ...stamped, response_metadata: {} })).not.toHaveProperty(
			'rateable'
		);
		expect(convertThreadMessage({ ...stamped, id: undefined })).not.toHaveProperty('rateable');
	});

	describe('toolCalls', () => {
		const call = (id: string | undefined) => ({ id, name: 'get_weather', args: { city: 'x' } });
		const chunk = (id?: string) => ({ type: 'tool_call_chunk', ...call(id), args: '{"ci' });
		const both = ['c1', 'c2'].map((id) => ({ id, name: 'get_weather' }));
		const ai = { type: 'ai', content: '', id: 'ai-1' };

		it('lists the calls by id and name, and is absent without any', () => {
			const message = { ...ai, tool_calls: [call('c1'), call('c2')] };
			expect(convertThreadMessage(message)).toMatchObject({ toolCalls: both });
			expect(convertThreadMessage({ ...ai, tool_calls: [] })).not.toHaveProperty('toolCalls');
		});

		it('leaves out a call without an id, also one still streaming', () => {
			const idless = [call(undefined), call('')];
			expect(convertThreadMessage({ ...ai, tool_calls: idless })).not.toHaveProperty('toolCalls');
			const streaming = { ...ai, content: [chunk()], tool_call_chunks: [chunk()] };
			expect(convertThreadMessage(streaming)).not.toHaveProperty('toolCalls');
		});

		it('keeps a finished call while the next one streams, in order', () => {
			// The stream's shape: `tool_calls` covers only the call still arriving.
			const streaming = { ...ai, tool_calls: [call('c2')], tool_call_chunks: [chunk('c2')] };
			const toolCall = { type: 'tool_call', ...call('c1') };
			const toolUse = { type: 'tool_use', id: 'c1', name: 'get_weather', input: {} };
			for (const finished of [toolCall, toolUse]) {
				const message = { ...streaming, content: [finished, chunk('c2')] };
				expect(convertThreadMessage(message)).toMatchObject({ toolCalls: both });
			}
		});

		it('reads complete args: tool_calls first, then a tool_call block, then tool_use input', () => {
			const message = {
				...ai,
				tool_calls: [call('c2')],
				content: [
					{ type: 'tool_use', id: 'c1', name: 'get_weather', input: { city: 'use' } },
					{ type: 'tool_call', id: 'c3', name: 'get_weather', args: { city: 'block' } },
					{ type: 'tool_use', id: 'c4', name: 'get_weather', input: 'not an object' },
					{ type: 'tool_use', id: 'c2', name: 'get_weather', input: { city: 'ignored' } },
					chunk('c2')
				]
			};
			const ids = ['c1', 'c3', 'c4', 'c2'].map((id) => ({ id, name: 'get_weather' }));
			expect(convertThreadMessage(message)).toMatchObject({ toolCalls: ids });
			expect(toolCallArgs(message)).toEqual(
				new Map([
					['c1', { city: 'use' }],
					['c2', { city: 'x' }],
					['c3', { city: 'block' }]
				])
			);
		});
	});

	it('should convert tool message to ToolMessage', () => {
		const item = {
			type: 'tool',
			content: 'Weather data',
			name: 'get_weather',
			tool_call_id: 'call-001',
			status: 'success'
		};

		const result = convertThreadMessage(item);

		expect(result).toEqual({
			type: 'tool',
			text: 'Weather data',
			tool_name: 'get_weather',
			id: 'call-001',
			status: 'success'
		});
	});

	it('should generate UUID when id is missing for human message', () => {
		const item = {
			type: 'human',
			content: 'Hello'
		};

		const result = convertThreadMessage(item);

		expect(result.type).toBe('user');
		expect(result.id).toBeDefined();
		expect(result.id.length).toBeGreaterThan(0);
	});

	it('should handle non-string content gracefully', () => {
		const item = {
			type: 'human',
			content: null,
			id: 'msg-001'
		};

		const result = convertThreadMessage(item);

		expect(result.text).toBe('');
	});

	it('should throw InvalidData for unexpected message type', () => {
		const item = {
			type: 'unknown',
			content: 'Hello',
			id: 'msg-001'
		};

		expect(() => convertThreadMessage(item)).toThrow(InvalidData);
		expect(() => convertThreadMessage(item)).toThrow('Unexpected message type: unknown');
	});

	it('should convert ai message with array content to AIMessage', () => {
		const item = {
			type: 'ai',
			content: [
				{ type: 'thinking', thinking: 'Let me think...' },
				{ type: 'text', text: 'Hello, human!' }
			],
			id: 'ai-msg-002'
		};

		const result = convertThreadMessage(item);

		expect(result).toEqual({
			type: 'ai',
			text: 'Hello, human!',
			thinking: 'Let me think...',
			id: 'ai-msg-002'
		});
	});

	it('should convert ai message with reasoning content block to AIMessage', () => {
		const item = {
			type: 'ai',
			content: [
				{ type: 'reasoning', reasoning: 'Let me reason...' },
				{ type: 'text', text: 'Hello, human!' }
			],
			id: 'ai-msg-002b'
		};

		const result = convertThreadMessage(item);

		expect(result).toEqual({
			type: 'ai',
			text: 'Hello, human!',
			thinking: 'Let me reason...',
			id: 'ai-msg-002b'
		});
	});

	it('should convert ai message with additional_kwargs reasoning_content', () => {
		const item = {
			type: 'ai',
			content: 'Hello, human!',
			additional_kwargs: { reasoning_content: 'My reasoning here' },
			id: 'ai-msg-003'
		};

		const result = convertThreadMessage(item);

		expect(result).toEqual({
			type: 'ai',
			text: 'Hello, human!',
			thinking: 'My reasoning here',
			id: 'ai-msg-003'
		});
	});

	it('should include thinking when content is empty but reasoning is present', () => {
		const item = {
			type: 'ai',
			content: '',
			additional_kwargs: { reasoning_content: 'Still reasoning...' },
			id: 'ai-msg-004'
		};

		const result = convertThreadMessage(item);

		expect(result).toEqual({
			type: 'ai',
			text: '',
			thinking: 'Still reasoning...',
			id: 'ai-msg-004'
		});
	});

	it('should not include a thinking field when no thinking is present', () => {
		const item = {
			type: 'ai',
			content: 'Plain response',
			id: 'ai-msg-005'
		};

		const result = convertThreadMessage(item);

		expect(result).not.toHaveProperty('thinking');
	});
});

describe('extractTextFromContent', () => {
	it('should return string content as-is', () => {
		expect(extractTextFromContent('Hello')).toBe('Hello');
	});

	it('should return empty string for empty string content', () => {
		expect(extractTextFromContent('')).toBe('');
	});

	it('should extract text from content array', () => {
		const content = [
			{ type: 'text', text: 'Hello ' },
			{ type: 'text', text: 'world' }
		];
		expect(extractTextFromContent(content)).toBe('Hello world');
	});

	it('should skip non-text blocks in content array', () => {
		const content = [
			{ type: 'thinking', thinking: 'Let me think' },
			{ type: 'text', text: 'Answer' }
		];
		expect(extractTextFromContent(content)).toBe('Answer');
	});

	it('should return empty string for empty content array', () => {
		expect(extractTextFromContent([])).toBe('');
	});

	it('should return empty string for null/undefined', () => {
		expect(extractTextFromContent(null)).toBe('');
		expect(extractTextFromContent(undefined)).toBe('');
	});

	it('should skip text blocks with a missing text field', () => {
		const content = [{ type: 'text' }];
		expect(extractTextFromContent(content)).toBe('');
	});

	it('should skip text blocks with a null text field', () => {
		const content = [{ type: 'text', text: null }];
		expect(extractTextFromContent(content)).toBe('');
	});

	it('should join only valid text blocks when mixed with malformed ones', () => {
		const content = [
			{ type: 'text', text: 'Hello ' },
			{ type: 'text' },
			{ type: 'text', text: null },
			{ type: 'text', text: 'world' }
		];
		expect(extractTextFromContent(content)).toBe('Hello world');
	});
});

describe('extractThinkingFromContent', () => {
	it('should extract from additional_kwargs.reasoning_content', () => {
		expect(extractThinkingFromContent('text', { reasoning_content: 'My reasoning' })).toBe(
			'My reasoning'
		);
	});

	it('should return undefined for empty reasoning_content', () => {
		expect(extractThinkingFromContent('text', { reasoning_content: '' })).toBeUndefined();
	});

	it('should fall through to content array when reasoning_content is empty', () => {
		const content = [{ type: 'thinking', thinking: 'X' }];
		expect(extractThinkingFromContent(content, { reasoning_content: '' })).toBe('X');
	});

	it('should extract from content array thinking blocks', () => {
		const content = [
			{ type: 'thinking', thinking: 'Let me think' },
			{ type: 'text', text: 'Answer' }
		];
		expect(extractThinkingFromContent(content)).toBe('Let me think');
	});

	it('should extract from content array reasoning blocks', () => {
		const content = [
			{ type: 'reasoning', reasoning: 'Let me reason' },
			{ type: 'text', text: 'Answer' }
		];
		expect(extractThinkingFromContent(content)).toBe('Let me reason');
	});

	it('should prefer additional_kwargs over content array', () => {
		const content = [{ type: 'thinking', thinking: 'From content' }];
		expect(extractThinkingFromContent(content, { reasoning_content: 'From kwargs' })).toBe(
			'From kwargs'
		);
	});

	it('should return undefined when no thinking present', () => {
		expect(extractThinkingFromContent('plain text')).toBeUndefined();
		expect(extractThinkingFromContent([{ type: 'text', text: 'Answer' }])).toBeUndefined();
	});

	it('should return undefined for null/undefined content with no kwargs', () => {
		expect(extractThinkingFromContent(null)).toBeUndefined();
	});

	it('should ignore a reasoning block whose reasoning field is an object', () => {
		const content = [{ type: 'reasoning', reasoning: { text: 'nested' } }];
		expect(extractThinkingFromContent(content)).toBeUndefined();
	});

	it('should ignore a thinking block with a missing thinking field', () => {
		const content = [{ type: 'thinking' }];
		expect(extractThinkingFromContent(content)).toBeUndefined();
	});

	it('should return undefined for a content array containing only malformed thinking blocks', () => {
		const content = [
			{ type: 'thinking' },
			{ type: 'reasoning', reasoning: { text: 'nested' } },
			{ type: 'reasoning', reasoning: null }
		];
		expect(extractThinkingFromContent(content)).toBeUndefined();
	});
});
