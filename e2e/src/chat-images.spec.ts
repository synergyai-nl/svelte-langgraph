import { test, expect } from './fixtures/test';
import { authenticateUser } from './fixtures/auth';
import { gotoFreshThread } from './fixtures/backend';
import { fakeRuns } from './fixtures/fakeRun';

// Model output is untrusted: an <img> would make the browser fetch the image at once, which
// jsdom cannot show.
test('an AI message with images renders their alt text and requests nothing', async ({
	page,
	chat
}) => {
	const imageUrl = 'https://image-probe.test/p.png';
	const answer = `![chart](${imageUrl})\n\n[![logo](${imageUrl})](https://example.com/home)`;
	const requested: string[] = [];
	page.on('request', (request) => {
		if (request.url().startsWith(imageUrl)) requested.push(request.url());
	});

	await authenticateUser(page);
	await gotoFreshThread(page);
	const runs = await fakeRuns(page, (sent) => ({
		first: [
			{
				method: 'values',
				data: {
					messages: [
						{ type: 'human', id: sent.id, content: sent.content, additional_kwargs: {} },
						{ type: 'ai', id: 'msg-1', content: answer, additional_kwargs: {}, tool_calls: [] }
					]
				}
			},
			{ method: 'lifecycle', data: { event: 'completed' } }
		]
	}));

	try {
		await chat.textInput.fill('Show me a chart');
		await chat.textInput.press('Enter');

		const message = await chat.expectAiReply('chart');
		await expect(message.getByText('chart', { exact: true })).toBeVisible();
		await expect(message.getByRole('link', { name: 'logo' })).toHaveAttribute(
			'href',
			'https://example.com/home'
		);
		await expect(message.locator('img')).toHaveCount(0);
		expect(requested).toEqual([]);
	} finally {
		await runs.close();
	}
});
