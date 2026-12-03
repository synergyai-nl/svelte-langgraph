import { describe, expect, it } from 'vitest';
import { isSafeHref, SAFE_LINK_PROTOCOLS } from './index.js';

describe('SAFE_LINK_PROTOCOLS', () => {
	it('holds exactly the documented schemes', () => {
		expect([...SAFE_LINK_PROTOCOLS].sort()).toEqual(['http:', 'https:', 'mailto:']);
	});
});

describe('isSafeHref', () => {
	it.each([
		'https://example.com/a',
		'http://example.com',
		'mailto:a@example.com',
		'HTTPS://example.com',
		'/docs',
		'docs/page',
		'#top',
		'',
		null,
		undefined
	])('accepts %j', (href) => {
		expect(isSafeHref(href)).toBe(true);
	});

	it.each([
		'javascript:alert(1)',
		'JaVaScRiPt:alert(1)',
		'data:text/html,y',
		'vbscript:y',
		'file:///etc/passwd',
		'http://'
	])('rejects %j', (href) => {
		expect(isSafeHref(href)).toBe(false);
	});
});
