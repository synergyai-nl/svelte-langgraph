// Message text is untrusted model output: a link stays clickable only for these schemes or a
// relative or fragment URL.
export const SAFE_LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

// `URL` parses as the browser does, so letter case cannot hide a `javascript:` scheme. A URL that
// does not parse is unsafe.
export function isSafeHref(href: string | null | undefined): boolean {
	try {
		return SAFE_LINK_PROTOCOLS.has(new URL(href ?? '', 'http://relative.invalid').protocol);
	} catch {
		return false;
	}
}
