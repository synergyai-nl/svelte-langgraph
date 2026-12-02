<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.ts';
	import { User } from '@lucide/svelte';
	import type { FeedbackScore, Message } from '#lib/svelte-langgraph-client/index.ts';
	import Markdown from 'svelte-exmarkdown';
	import { gfmPlugin } from 'svelte-exmarkdown/gfm';
	import AIMessageActions from './AIMessageActions.svelte';
	import UserMessageActions from './UserMessageActions.svelte';
	import UserMessageEdit from './UserMessageEdit.svelte';
	import ThinkingBlock from './ThinkingBlock.svelte';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		message: Message;
		onEdit?: (message: Message, newText: string) => Promise<boolean>;
		onRegenerate?: (message: Message) => void;
		onFeedback?: (message: Message, type: FeedbackScore, comment?: string) => Promise<void>;
		/** Whether this message's thinking block should show its "still streaming" animation. */
		isThinkingActive?: boolean;
	}

	let { message, onEdit, onRegenerate, onFeedback, isThinkingActive = false }: Props = $props();

	const plugins = [gfmPlugin()];

	// Message text is untrusted model output: a link stays clickable only for these schemes or a
	// relative or fragment URL. `URL` parses as the browser does, so letter case cannot hide a
	// `javascript:` scheme.
	const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
	function isSafeHref(href: string | null | undefined): boolean {
		try {
			return SAFE_LINK_PROTOCOLS.has(new URL(href ?? '', 'http://relative.invalid').protocol);
		} catch {
			return false;
		}
	}

	let isHovered = $state(false);
	let isEditing = $state(false);
	let editText = $state('');

	function startEditing() {
		editText = message.text;
		isEditing = true;
	}

	function cancelEditing() {
		isEditing = false;
	}

	async function confirmEdit() {
		if (editText.trim() && editText !== message.text) {
			// Only close the editor if the edit was accepted (rejected when a run is streaming)
			if (await onEdit?.(message, editText)) {
				isEditing = false;
			}
		} else {
			isEditing = false;
		}
	}
</script>

<div class="mb-6 w-full {message.type === 'user' ? 'flex justify-end' : 'flex justify-start'}">
	<div
		class="flex items-start gap-3 {message.type === 'user'
			? 'max-w-[70%] flex-row-reverse'
			: 'max-w-[80%]'}"
	>
		<div class="bg-muted mt-4 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full">
			<User size={20} class="text-foreground" />
		</div>
		<div class="relative w-full">
			{#if message.type === 'user' && isEditing}
				<UserMessageEdit bind:value={editText} onConfirm={confirmEdit} onCancel={cancelEditing} />
			{:else}
				<!-- `data-message-type` is the stable, styling-independent hook E2E page objects use to
				     tell AI replies from the user's own bubbles (see e2e/src/pages/chat-surface.page.ts). -->
				<div
					role="group"
					data-message-type={message.type}
					onmouseenter={() => (isHovered = true)}
					onmouseleave={() => (isHovered = false)}
					class="relative w-full"
				>
					{#if message.type === 'ai'}
						{#if message.thinking}
							<ThinkingBlock thinking={message.thinking} active={isThinkingActive} />
						{/if}
						{#if message.text}
							<Card.Root class="border-border-card bg-muted border shadow-sm">
								<Card.Content class="prose prose-gray dark:prose-invert max-w-none text-sm">
									<Markdown md={message.text} {plugins}>
										{#snippet a(props)}
											{@const { children, href, ...rest } = props}
											{#if isSafeHref(href)}
												<a {href} {...rest}>{@render children?.()}</a>
											{:else}
												{@render children?.()}
											{/if}
										{/snippet}
									</Markdown>
								</Card.Content>
							</Card.Root>
						{/if}
						{#if message.stopped}
							<!-- Above the actions row, which is placed absolutely under what comes before it. -->
							<p data-testid="message-stopped" class="text-muted-foreground mt-1 text-xs">
								{m.slg_chat_reply_stopped()}
							</p>
						{/if}
						{#if message.text}
							<AIMessageActions
								{message}
								{isHovered}
								{onRegenerate}
								onFeedback={onFeedback && ((type, comment) => onFeedback(message, type, comment))}
								feedbackAvailable={message.type === 'ai' && message.rateable === true}
							/>
						{/if}
					{:else}
						<Card.Root class="bg-foreground border-0 shadow-sm">
							<Card.Content
								class="prose prose-invert text-background max-w-none text-sm whitespace-pre-wrap"
							>
								{message.text}
							</Card.Content>
						</Card.Root>
						{#if onEdit}
							<UserMessageActions {isHovered} onEdit={startEditing} />
						{/if}
					{/if}
				</div>
			{/if}
		</div>
	</div>
</div>
