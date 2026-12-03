# sv

> **Monorepo note:** This app is part of the svelte-langgraph monorepo. See the [root README.md](../../README.md) for development setup (Proto + moon).

Svelte frontend project.

## Getting started

### Requirements

- Proto (installs pinned moon and pnpm via `.prototools`)
- Node 24 LTS (managed by moon/proto)

From the **repo root**, run `proto install` then use moon tasks — do not rely on `pnpm install` or `npm run dev` at the monorepo root.

### Developing

Start the frontend dev server from the repo root:

```bash
moon frontend:dev
```

Or start the full local stack (frontend, backend, and OIDC mock):

```bash
moon :dev :oidc-mock
```

You can also use npm scripts from this directory if needed:

```bash
npm run dev

# or start the server and open the app in a new browser tab
npm run dev -- --open
```

### Building

To create a production version of your app:

```bash
npm run build
```

You can preview the production build with `npm run preview`.

> To deploy your app, you may need to install an [adapter](https://svelte.dev/docs/kit/adapters) for your target environment.

---

## Installing the chat UI from the registry

The chat components (`src/lib/components/chat/` in this repo) are published as a
[shadcn-svelte custom registry](https://www.shadcn-svelte.com/docs/registry) in two items:

- `chat`, for a fresh install. It ships no files: it lists the stock shadcn-svelte components
  the chat uses (`button`, `card`, `dialog`, `sheet`, `sidebar`, `spinner`, `textarea`,
  `tooltip`, the `is-mobile` hook and the shadcn-svelte-extras `use-clipboard` hook) and
  `chat-core`.
- `chat-core`, for updates. It holds the chat's own files and npm packages, and lists no
  stock components, so adding it never touches your `ui/` or `hooks/`.

`moon frontend:registry-build` builds `registry.json` into `static/r/` (gitignored; `build`
and `dev` run it first), so the frontend serves the items at `/r/chat.json` and
`/r/chat-core.json`.

### Requirements

- SvelteKit **3**. The items import through the `#lib` package-import alias, so your
  `components.json` aliases must use `#lib` too (`"lib": "#lib"`, `"ui": "#lib/components/ui"`,
  `"hooks": "#lib/hooks"`, `"utils": "#lib/utils"`, and a `package.json` `imports` entry
  `"#lib/*": "./src/lib/*"`; `sv create` sets these up). The CLI rewrites the items' imports to
  whatever aliases your `components.json` declares.
- Tailwind CSS v4, with shadcn-svelte initialised (`shadcn-svelte init`).
- Paraglide (`@inlang/paraglide-js`).
- `tailwind-variants` and `bits-ui`. `shadcn-svelte init` installs the first, and `bits-ui`
  comes with the stock components. The chat items do not list them, so they leave your ranges
  alone.
- An agent server that serves Agent Protocol v2, which the chat's stream speaks. The chat calls
  `POST /threads/{id}/commands` (starts runs), `POST /threads/{id}/stream/events` (an event
  stream that stays open), `GET /threads/{id}/state` (loads a thread), `POST
/threads/{id}/history` (finds the checkpoint an edit or regenerate forks from) and `POST
/threads/{id}/runs/{run_id}/cancel` (Stop), besides the thread routes of the thread list.
  Aegra 0.12 is the version tested; it serves v2 unless `FF_V2_EVENT_STREAMING=false`, and it is
  the first whose v2 commands apply the `create_run` auth handler fully
  ([GHSA-w5hm-3qhp-8mqp](https://github.com/aegra/aegra/security/advisories/GHSA-w5hm-3qhp-8mqp)).
  See the 2026-11-26 entry of `docs/upgrading.md` for what a server without these routes shows.

### Layout

The items install into three folders they own. Everything else in your app is yours.

- `#lib/components/svelte-langgraph/`: the components, flat, with the `ThreadList/` and
  `ScrollableContainer/` subfolders.
- `#lib/svelte-langgraph-client/`: the client library, until the client is published to npm.
  The chat imports it through your `lib` alias (`#lib/svelte-langgraph-client/index.ts`), so it
  needs no `alias` in `vite.config.ts`.
- `messages/svelte-langgraph/`: the chat strings, one file per locale (steps 3 and 4).

The CLI logs "chat installed at src/lib/components/chat" and "chat-core installed at
src/lib/components/chat-core"; neither folder is created, the files are in the folders above.

### Steps

1. Install `chat`:

   ```bash
   pnpm dlx shadcn-svelte@1.8.0 add https://svelte-langgraph-demo.synergyai.nl/r/chat.json
   ```

   That URL serves the items built from `main`. The CLI resolves `chat`'s `./chat-core.json`
   next to it.

   **Answer No for the stock components you already have.** shadcn-svelte has no "skip if it
   exists": when some of the stock components are already installed, the CLI lists them and
   asks "Would you like to overwrite all existing files?". Keep its default, "No, let me
   decide individually". It then asks per item, for example "Would you like to overwrite your
   existing button registry:ui?", and that prompt defaults to **Yes**: answer No (`n`) for
   each. The chat only uses stock variants and sizes, so your own versions work. `-y` does not
   answer these prompts, and `-o` overwrites them all without asking. Measured with shadcn-svelte
   1.8.0 on an app with `button` and `sidebar` already installed and customised:

   ```text
   ▲  The following items already exist:
   │  button, is-mobile, sheet, sidebar, input, tooltip, skeleton, separator
   ◇  Would you like to overwrite all existing files?
   │  No, let me decide individually
   ▲  Item button already exists at src/lib/components/ui/button
   ◇  Would you like to overwrite your existing button registry:ui?
   │  No
   …  (the same for is-mobile, sheet, sidebar, input, tooltip, skeleton, separator)
   ◇  card installed at src/lib/components/ui/card
   ◇  dialog installed at src/lib/components/ui/dialog
   ◇  spinner installed at src/lib/components/ui/spinner
   ◇  textarea installed at src/lib/components/ui/textarea
   ◇  chat installed at src/lib/components/chat
   ◇  use-clipboard installed at src/lib/hooks/use-clipboard
   ◇  chat-core installed at src/lib/components/chat-core
   ```

   The customised `button` and `sidebar` stayed as they were; the missing stock components and
   the chat's own files were installed.

   The chat uses your stock components, including `sidebar` and `spinner`, and copies through
   the `use-clipboard` hook. The thread list draws its own sidebar shell (`ThreadListPanel`), so
   it fits any container; it only needs a stock `Sidebar.Provider` around it (see "Thread list
   layout" below).

   `ThreadList`, `Conversation` and `ChatSurface` must be rendered inside `<LangGraph>` and throw
   at init otherwise, the same way shadcn's `Sidebar.*` parts require `Sidebar.Provider`.

2. Register the typography plugin in your app CSS (the item installs `@tailwindcss/typography`,
   which `ChatMessage` uses for its `prose` classes, but cannot register it for you):

   ```css
   @plugin '@tailwindcss/typography';
   ```

3. Load those messages alongside your own: in `project.inlang/settings.json`, make
   `pathPattern` an array (needs `@inlang/plugin-message-format` 4.5.0 or newer):

   ```json
   "plugin.inlang.messageFormat": {
   	"pathPattern": ["./messages/{locale}.json", "./messages/svelte-langgraph/{locale}.json"]
   }
   ```

   Then run `vite dev` or `vite build` once (or `paraglide-js compile`), so the chat messages
   are compiled before you run `svelte-check`.

4. Edit the chat UI's strings in `messages/svelte-langgraph/{locale}.json`. The item ships
   `en`, `nl` and `hi`, and Paraglide compiles only the `locales` in your settings: delete the
   files for locales you don't ship (the next update restores them), or add the locale to
   `locales`. Add a new locale by adding its file there and to `locales`.
   Every chat key is prefixed `slg_` (`m.slg_cancel()`), so it cannot collide with your own keys:
   Paraglide's message-format plugin merges every `pathPattern` file and the last file wins silently,
   so an unprefixed shared key would shadow your app's own string.
   If you overrode strings under the old unprefixed names, rename those keys.

5. Tidy up after the add:
   - **Prettier.** `prettier-plugin-tailwindcss` re-sorts the `prose` classes once the
     typography plugin from step 2 is registered. Run Prettier over the installed files after
     each add.
   - **ESLint.** `ThreadListItem` renders an `<a href>` from `hrefFor`, which must return a
     resolved path. `svelte/no-navigation-without-resolve` flags it; turn the rule off for
     `src/lib/components/svelte-langgraph/**` (the same override you may already have for
     `ui/**`).
   - **Font weights.** The components use `font-medium`: `ChatToolMessage` (three times),
     `SuggestionCard`, and the stock `dialog-title`, `sidebar-group-label` and
     `sidebar-menu-button` (the active row). If your app has a weight policy, patch them after
     each add.
   - **Dependencies.** The chat adds only `@langchain/langgraph-sdk`, `@langchain/svelte`,
     `@lucide/svelte`, `@tailwindcss/typography` and `svelte-exmarkdown` under `dependencies`,
     and `@types/node` (which Paraglide's generated `server.js` needs) under `devDependencies`.
     The CLI reinstalls a package whose range declared in the app's `package.json` falls outside the listed range, so
     `@lucide/svelte` is listed as `>=0.562.0` and `@types/node` as `*`: a version you already
     have stays. `shadcn-svelte init` installs `@lucide/svelte` only for Lucide icon presets.
     The chat is built and tested on `@langchain/svelte` 1.2.15 and `@langchain/langgraph-sdk`
     1.17.0, the SDK version that binding pins: keep your own SDK range resolving to it, so one
     copy is installed. The binding's peers are `svelte` 5 and `@langchain/core` `^1.1.48`, the SDK's
     `@langchain/core` `^1.3.2`: together `svelte` 5 and core `^1.3.2`, which your package manager
     installs unless you pin older ones. The stock components carry their own ranges, which the CLI
     writes when it installs them: in the test above, the setup's `add button sidebar` (before
     the chat) set `tailwind-variants` to `^3.3.1` over `init`'s `^4.0.1`. The chat install that
     followed, with `button` declined, added only the chat's own packages. Check `package.json`
     after a fresh install. An adapter-node app that ships without `node_modules` keeps the
     packages under `devDependencies`.

### Updating

Add `chat-core`, which never touches `ui/` or `hooks/`:

```bash
pnpm dlx shadcn-svelte@1.8.0 add https://svelte-langgraph-demo.synergyai.nl/r/chat-core.json -y -o
```

It rewrites every file in the chat's three folders, so it reverts your hand edits there: run
`git diff` afterwards and re-apply them. `package.json` and your lockfile may change when the
chat's npm packages change. Files the chat no longer ships stay behind; delete the three
folders before the update to drop them. Measured with shadcn-svelte 1.8.0 on the app above,
after a hand edit to `ChatLoader.svelte`:

```text
◇  Components to install:
│  https://…/r/chat-core.json
◇  chat-core installed at src/lib/components/chat-core
└  Success! Components added.
```

`git status` then showed only the reverted `svelte-langgraph/ChatLoader.svelte`.

When a release needs a stock component you don't have yet, its release notes say so: run
`pnpm dlx shadcn-svelte@1.8.0 add <name>` for it, then update as above.

### Moving from the `components/chat/` trial layout

1. Back up your hand edits to the chat files.
2. Install `chat.json` as in step 1, answering No for the stock components you already have.
3. Move your imports to `#lib/components/svelte-langgraph/`, put a stock `Sidebar.Provider`
   where you use `ThreadList` (see "Thread list layout"), and in `project.inlang/settings.json`
   change the `./messages/chat/{locale}.json` entry of `pathPattern` to
   `./messages/svelte-langgraph/{locale}.json` (see [step 3](#steps)). Run `vite dev` or a build
   once so Paraglide regenerates the `slg_` messages, then delete the old `components/chat/`,
   `components/ChatLoader.svelte`, `ui/copy-button/` and `messages/chat/`.
   Replace the trial's patched `ui/sidebar/` and `ui/spinner/` with stock
   (`pnpm dlx shadcn-svelte@1.8.0 add sidebar spinner -o`), then re-apply your own brand
   tweaks: the patched `Sidebar.Provider` only enables Cmd/Ctrl+B and writes the
   `sidebar_state` cookie once a `Sidebar.Root` is mounted, and the thread list no longer
   renders one, so with the patched copies both silently stop.

### Backend routes

Besides the LangGraph API, the client calls `POST {url}/titles` and `POST {url}/feedback`,
custom routes of this repo's demo backend. A backend that lacks them gets a failed request per
settled run and per page load unless you opt out of titles:

- **Titles.** `<LangGraph titles={false}>` requests no titles, so
  `/titles` is never called and thread titles stay as dates. The default is `true`. With titles on, the backend must accept
  `POST {url}/titles` with `{ messages: [{ type, content }] }` (the opening exchange; `type` is `'human' | 'ai'`) and answer
  `{ title: string | null }`; the client then stores the title in the thread's `metadata.title`
  itself.
- **Feedback.** `POST {url}/feedback` takes `{ thread_id, message_id, score, comment? }`. A
  message is only rateable when its `response_metadata.run_id` is set, which the demo backend
  stamps per run; without it the rating buttons stay disabled and `/feedback` is never called.
  There is no prop for this, so a backend without the route and with `run_id` set would get
  failed rating requests.

See "Feedback architecture and upstream migration" in
[`apps/backend/README.md`](../backend/README.md#feedback-architecture-and-upstream-migration)
for what to port.

### Minimal usage

A bounded-height container holding the provider, and a child that creates the first thread and
renders `ChatSurface` (which fills and scrolls inside the container). `<LangGraph>` builds its
client only when `token` is truthy; pass a pre-built `client` instead otherwise. Set `graph` to
your server's graph id: the key under `graphs` in your `aegra.json` or `langgraph.json`. It
defaults to `'chat'`, which only fits servers that use that key. The same id tags the threads
the chat creates (`metadata.graph_id`) and filters the thread list, so it must name the
assistant's graph even when you pass `assistantId`: the server re-tags a thread with the
assistant's graph on its first run, and a thread tagged otherwise drops out of the list. A wrong
id fails assistant
resolution; `ChatSurface` then shows an error with a Retry button instead of its loader. Pass
`graph` explicitly. The token is sent as a bearer token: send whatever your backend validates,
normally an access token for your API's audience. Which token that is depends on your backend's
auth handler.

```svelte
<!-- +page.svelte -->
<script lang="ts">
	import { PUBLIC_LANGGRAPH_API_URL } from '$app/env/public';
	import LangGraph from '#lib/components/svelte-langgraph/LangGraph.svelte';
	import Chat from './Chat.svelte';

	let { data } = $props(); // however your app exposes the token your backend validates
</script>

<div class="h-[32rem] w-full max-w-md overflow-hidden rounded-xl border">
	<LangGraph url={PUBLIC_LANGGRAPH_API_URL} token={data.accessToken} graph="chat">
		<Chat />
	</LangGraph>
</div>
```

Declare the variable in your app's `src/env.ts` so `$app/env/public` exports it (SvelteKit 3
replaces `$env/dynamic/public`):

```ts
// src/env.ts
import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	PUBLIC_LANGGRAPH_API_URL: { public: true, schema: (input) => input }
});
```

```svelte
<!-- Chat.svelte: must be a child of <LangGraph> to read its context -->
<script lang="ts">
	import ChatSurface from '#lib/components/svelte-langgraph/ChatSurface.svelte';
	import { useLangGraph } from '#lib/components/svelte-langgraph/langGraphContext.svelte.js';

	const ctx = useLangGraph();

	// Without a router, nothing selects a thread: create the first one. The error gate stops a
	// failed creation from retrying forever.
	$effect(() => {
		if (ctx.client && !ctx.activeThreadId && !ctx.creatingThread && !ctx.createThreadError) {
			ctx.createThread();
		}
	});
</script>

{#if ctx.createThreadError}
	<p role="alert">
		Could not start a chat. <button onclick={() => ctx.createThread()}>Try again</button>
	</p>
{:else}
	<ChatSurface />
{/if}
```

Full reference: [`+page.svelte`](src/routes/demo/embedded/+page.svelte) and
[`EmbeddedChatSurface.svelte`](src/routes/demo/embedded/EmbeddedChatSurface.svelte) of the
embedded demo.

`<LangGraph>` takes no layout props and renders no element of its own: its children land in
your markup as is, inside a `Tooltip.Provider` with no delay.

### Thread list layout

`ThreadList` needs a stock `Sidebar.Provider` above it, which you own, as in shadcn;
`ChatSurface` is just the conversation pane and renders none. Put `ThreadList` and your content
pane side by side as the provider's direct children, with a `Sidebar.Trigger` in the pane: on
mobile it is the only way to open the thread list's drawer. Stock `Sidebar.Provider` is
`min-h-svh`; inside a bounded container, pass `class="h-full min-h-0"` so it fills the container
instead of the viewport. The provider brings the Cmd/Ctrl+B shortcut and the `sidebar_state`
cookie. Both come from your stock `ui/sidebar` (`constants.ts`), not from the chat, so the chat does
not prefix them. Every stock provider uses the same cookie name and listens for the same shortcut
on `window`, so a second `Sidebar.Provider` in your app writes that cookie too and also toggles on
Cmd/Ctrl+B.

```svelte
<script lang="ts">
	import { PUBLIC_LANGGRAPH_API_URL } from '$app/env/public';
	import * as Sidebar from '#lib/components/ui/sidebar/index.ts';
	import LangGraph from '#lib/components/svelte-langgraph/LangGraph.svelte';
	import ChatSurface from '#lib/components/svelte-langgraph/ChatSurface.svelte';
	import { ThreadList } from '#lib/components/svelte-langgraph/ThreadList';

	let { data } = $props();
</script>

<!-- Rows pick a thread and "New chat" creates one; ChatSurface follows the selection. -->
<LangGraph url={PUBLIC_LANGGRAPH_API_URL} token={data.accessToken}>
	<Sidebar.Provider class="h-full min-h-0">
		<ThreadList />
		<div class="flex min-w-0 flex-1 flex-col">
			<Sidebar.Trigger />
			<ChatSurface />
		</div>
	</Sidebar.Provider>
</LangGraph>
```

Full reference: [`routes/chat/+layout.svelte`](src/routes/chat/+layout.svelte), which also
seeds the provider's `open` from the cookie (`bind:open`).

### One conversation on your own thread

For an app without a thread list, set `<LangGraph threadList={false}>`: the provider then sends no
`POST {url}/threads/search`, not at start, after a run or after a title. Titles still follow
`titles`; set `titles={false}` too unless your app reads `metadata.title` itself. A `ThreadList`
rendered anyway shows its empty state. Set it at mount. The default is `true`.

When your app already knows the thread id, `getOrCreateThread(client, graph, { threadId,
metadata })` creates that thread if it is missing and returns it otherwise, in one request
(`if_exists: 'do_nothing'`). An existing thread is returned unchanged; on creation, the thread
gets `metadata` with `graph_id` set to `graph`, over the same key in `metadata`: the thread list
filters on it, and Aegra stamps the assistant's graph on every run anyway. Errors reach you unchanged; Aegra answers 409 for an id
that another user owns.

```svelte
<!-- Coach.svelte: a child of <LangGraph graph="coach" threadList={false} titles={false}> -->
<script lang="ts">
	import { getOrCreateThread } from '@svelte-langgraph/client';
	import ChatSurface from '#lib/components/svelte-langgraph/ChatSurface.svelte';
	import { useLangGraph } from '#lib/components/svelte-langgraph/langGraphContext.svelte.js';

	let { threadId, topic }: { threadId: string; topic: string } = $props();
	const ctx = useLangGraph();

	// Safe to repeat: an existing thread is returned as it is.
	const thread = $derived(
		ctx.client && getOrCreateThread(ctx.client, ctx.graph, { threadId, metadata: { topic } })
	);
</script>

{#await thread then ready}
	<!-- Waits for the assistant and remounts on a new client, assistant or thread. -->
	{#if ready}<ChatSurface threadId={ready.thread_id} />{/if}
{:catch}
	<p role="alert">Could not open the chat.</p>
{/await}
```

### Changing outgoing requests

`<LangGraph onRequest>` takes the SDK's own `onRequest` hook (`RequestHook` from
`@langchain/langgraph-sdk`). It runs once per SDK request after the bearer is set (HTTP retries
reuse its result; stream reconnects call it again), and may return a changed `RequestInit`; an
error it throws fails the request. The title and feedback routes do not pass through it: it is
the SDK's hook, they are not sent by the SDK, and running it there would make it an API of our
own with its own semantics. So a header the hook computes per request does not reach them; only
the static `headers` and the token function do. The hook is read per
request, so passing a new function does not rebuild the client. It has no effect when you pass
`client`: give `createClient(url, token, headers, { onRequest })` the hook instead.

For example, for a backend that refuses a client-chosen message `id` (the SDK adds one to input
messages, and `Conversation` sets its own):

```svelte
<script lang="ts">
	import type { RequestHook } from '@langchain/langgraph-sdk';

	const dropMessageIds: RequestHook = (url, init) => {
		if (!url.pathname.endsWith('/commands') || typeof init.body !== 'string') return init;
		const body = JSON.parse(init.body);
		for (const message of body.params?.input?.messages ?? []) {
			delete message.id;
		}
		return { ...init, body: JSON.stringify(body) };
	};
</script>

<LangGraph url={PUBLIC_LANGGRAPH_API_URL} token={data.accessToken} onRequest={dropMessageIds}>
	<Chat />
</LangGraph>
```

### Run errors

When a run fails, the message list shows an error card (`data-testid="chat-error"`) with the
localized text of `slg_error_generic` ("Something went wrong. Try again."), never the server's
message. The stream logs the raw error to the console, and `api.error` holds it for a custom
`children` composition. `MessagesList` shows a Retry button only when it gets `onRetryError`.
`Conversation`'s default composition passes its `retry`, so a `children` composition decides for
itself, for example no Retry while the user lacks access. When a run ends before the client sees
the server echo the sent message (a send refused with a 401, say, or stopped first), the message
leaves the list and `Conversation` puts the text back in the composer, as its own paragraph ahead
of a draft typed meanwhile; a response lost after the server stored the message looks the same.
The put-back can land while the user types, and sending the merged input sends one new message. An edit or regenerate that finds no checkpoint to fork from shows the same
error card.

`api.retry()` repeats the action that failed: a send or an edit with its first message id, which
the server replaces rather than stores twice, and a regenerate, a run without text or a field write
(`sync.field(name).set(v)`) as such. Each submit passes its own `onError`, so a failed field write
shows its own error, and its Retry writes the field again; a field write that succeeds leaves a
failed chat run's card and Retry as they were. Text put back in the composer is resent only while
unchanged (Retry takes it out and leaves a draft); otherwise Retry just clears the error (unless
the server's echo arrived since: then it resends the message with its id and leaves the draft).
Merging by id deduplicates messages, not runs: a response lost while the original run still runs
on the server gets a second run next to it. And a message that already has an answer gets no new
one (the demo graph ends that run without a model call); Regenerate is for a fresh answer.
`api.retry` is `undefined`, and the card shows no Retry, when no action failed (a failed history
load). A run cut off after a tool result leaves a `ToolMessage` last; Retry's resend keeps it last,
so the graph must answer from it (the template's `phase_gate` does).

Stop cancels the run and keeps the partial reply on screen, marked Stopped, with Copy but no
Regenerate and no rating buttons. The partial reply is client-only: it goes away on the next action
or after a reload. A reply that had finished stays as it was.

### Composing your own conversation

`Conversation` hands its `children` snippet the reactive `api` (messages, input, `submit`, `stop`,
`error`, ...), so you can build the layout yourself. `api.submit(text)` sends `text` as a human message, whatever
it is; `api.submit()` starts a run without one (`{ messages: [] }`), for an agent that speaks first
or a backend that answers the last human message again. Both are a no-op while a run is active, and
`submit()` also while the history is loading. `MessageComposer` never submits blank input; a
composer you write yourself must check before it calls `submit`. During a run (`isStreaming`) its
input stays editable and keeps focus, also after Send or Stop, so the next message can be typed;
Stop replaces Send and Enter sends nothing. `disabled` turns input and Send off, as the default composition does while the
history loads. This one omits `onEdit`/`onRegenerate`, so user
messages have no Edit and AI messages no Regenerate (Copy stays).

```svelte
<script lang="ts">
	import Conversation from '#lib/components/svelte-langgraph/Conversation.svelte';
	import MessagesList from '#lib/components/svelte-langgraph/MessagesList.svelte';
	import MessageComposer from '#lib/components/svelte-langgraph/MessageComposer.svelte';
	import { useLangGraph } from '#lib/components/svelte-langgraph/langGraphContext.svelte.js';

	const ctx = useLangGraph();
</script>

<!-- Conversation reads threadId, the client and the assistant once, at init, and throws if the
     provider has not resolved the latter two yet. Gate and key it like ChatSurface does. -->
{#if ctx.client && ctx.assistantId && ctx.activeThreadId}
	{#key ctx.activeThreadId}
		{#key ctx.client}
			{#key ctx.assistantId}
				<Conversation threadId={ctx.activeThreadId}>
					{#snippet children(api)}
						<div class="flex h-full min-h-0 flex-col">
							<div class="min-h-0 flex-1 overflow-y-auto pb-4">
								<MessagesList
									messages={api.messages}
									finalAnswerStarted={api.finalAnswerStarted}
									isStreaming={api.isLoading}
									generationError={api.error}
									onRetryError={api.retry}
								/>
							</div>
							<MessageComposer
								bind:value={() => api.input, (v) => api.setInput(v)}
								isStreaming={api.isLoading}
								disabled={api.isThreadLoading}
								onSubmit={() => api.submit(api.input)}
								onStop={api.stop}
							/>
						</div>
					{/snippet}
				</Conversation>
			{/key}
		{/key}
	{/key}
{/if}
```

An AI message that calls tools lists them in `toolCalls` as `{ id, name }`; a call appears once it
has both. Arguments are partial while a call streams; they are on the matching tool message's
`payload` once the result arrives. A tool message's `id` is its call's `id` when the server sends
one, so a composition can tell an agent waiting for a tool from one that said nothing:

```ts
const answered = new Set(api.messages.filter((m) => m.type === 'tool').map((m) => m.id));
const lastAi = api.messages.findLast((m) => m.type === 'ai');
// Calls of the last AI message that have no tool message yet, while a run is going.
const pending = api.isLoading ? (lastAi?.toolCalls ?? []).filter((c) => !answered.has(c.id)) : [];
```

Two layout rules for `MessagesList`:

- It scrolls its newest message into view by looking for an ancestor with the literal class
  `overflow-y-auto` (`ScrollableContainer/scrollControls.ts`, `closest('.overflow-y-auto')`).
  `overflow-auto` or `overflow-y-scroll` will not do.
- Its container hard-codes `mx-auto w-full max-w-4xl px-4 py-8` (`ScrollableContainer.svelte`), so
  size and pad the scroll area around it, not the list.

### Test-install from a local checkout

`moon frontend:dev` builds the item first, so with it running, in the consumer project run:

```bash
pnpm dlx shadcn-svelte@1.8.0 add http://localhost:5173/r/chat.json
```

The CLI only accepts URLs, not file paths.

Without the dev server, build and serve only the item: `moon frontend:registry-build`, then
`python3 -m http.server 4877 -d apps/frontend/static/r`, and add
`http://localhost:4877/chat.json` (or `chat-core.json` to update).

---

## Generic state synchronisation (`createStateSync`)

`@svelte-langgraph/client` (`packages/client/`) contains a runtime-schema-driven state-sync
primitive built on Svelte 5 runes.

### Usage

```svelte
<script lang="ts">
	import { createStateSync } from '#lib/svelte-langgraph-client/index.ts';
	import StateField from '#lib/components/svelte-langgraph/StateField.svelte';

	// stream is the return value of useStream(); client and assistantId come from props
	const sync = createStateSync({ stream, client, assistantId });
</script>

<!-- Renders an enum <select> for the 'phase' field; renders nothing while schema loads -->
<StateField name="phase" field={sync.field('phase')} label="Phase" />
```

`sync.schema` is a reactive `SchemaStatus` value:

| Status                      | Meaning                                                    |
| --------------------------- | ---------------------------------------------------------- |
| `{ status: 'loading' }`     | Schema fetch in flight                                     |
| `{ status: 'ok', fields }`  | Schema loaded; `fields` is a `Record<string, FieldSchema>` |
| `{ status: 'unavailable' }` | Schema absent or fetch failed                              |

`sync.field(name)` returns a `FieldBinding` with reactive getters:

- **`value`** — current value from `stream.values`; `undefined` on a fresh thread.
- **`schema`** — parsed `FieldSchema` (or `undefined` while loading/unavailable).
- **`options`** — enum options (`string[]`), empty for non-enum or while loading.
- **`set(v)`** — write a new value via a graph-mediated submit (see below).

### Graph-mediated write path

`field.set(v)` calls `stream.submit({ [name]: v }, { multitaskStrategy: 'enqueue', config: { configurable: { state_only_submit: true } } })`.

This triggers a _state-only run_ through the graph: the backend's `phase_gate`
middleware (a `@before_agent` hook in `graph.py`) applies the new field value and
jumps to `end` without invoking the LLM. `useStream` shows the new value at once and takes the
server's from the run's `values`; it rolls the value back when the run ends without writing state.

Submitting while `stream.isLoading` is true enqueues the call behind the running turn
(`multitaskStrategy: 'enqueue'`; the stream's default would cancel that turn). The value is
not shown on the queued path until the queued run starts.

Caveats of graph-mediated writes:

- **"State-only" depends on the `state_only_submit` marker.** `field.set()` sends that
  marker in run config, so `phase_gate` ends the run without an LLM call even when
  checkpoint state still ends in a dangling HumanMessage (e.g. a prior generation was
  cancelled or failed). A state write submitted _without_ the marker falls back to the
  last-message heuristic — the agent runs whenever the thread's last message is a human
  message — and will trigger a generation for that dangling message.
- **Checkpoint branching rewinds synced fields.** Regenerating or editing a message
  branches from an earlier checkpoint, restoring the _entire_ state at that point — a
  field changed after the original response is reverted on the new branch.
- **Concurrent tool writes need a reducer.** If a tool can write a synced field via
  `Command(update={...})` (like the demo `change_phase` tool), the backend's state
  field must declare a reducer — e.g. `phase: Annotated[Phase, last_value]` in
  `graph.py`, using `svelte_langgraph/reducers.py`'s `last_value`. Without one, two
  calls to that tool inside a single assistant message (parallel tool calls) crash
  the run with LangGraph's `InvalidUpdateError`, because `ToolNode` runs tool calls
  concurrently and only merges `Command`s that target the parent graph. `last_value`
  resolves concurrent writes to the most recently produced one — matching the
  intuitive "last instruction wins" reading of a multi-step user request.

### Degraded mode

If `client.assistants.getSchemas` fails (network error, 404, etc.) or returns a `null`
`state_schema`, `sync.schema.status` becomes `'unavailable'`. `StateField` renders
nothing in that case — the chat continues to work normally. No explicit error handling
is needed in consuming components.

### `threads.updateState` — expert escape hatch

`client.threads.updateState` can bypass the graph and write directly to the thread
checkpoint. It is deliberately **not** used by `createStateSync` due to these hazards:

- **No server-side validation** — the write bypasses the graph, so `phase_gate` never
  runs to reject it. The bad value is checkpointed and then fails every subsequent run
  until a valid value is written.
- **HTTP 409 during runs** — calling it while a run is active raises a conflict error.
- **Invisible to `useStream`** — the live stream ignores the write until the next reconnect.
- **Checkpoint forking** — the next `stream.submit` call branches from the wrong checkpoint.

Use `threads.updateState` only when you need out-of-band state surgery and are prepared
to handle all of the above.
