import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createTrackingDraft,
	createTrackingLinkId,
	createTrackingToken,
	isTrackingLinkId,
	isTrackingToken,
	normalizeTrackingBaseUrl
} from '../src/utils/tracking-utils.js';

test('validates tracking tokens, link ids, and base urls', () => {
	const token = createTrackingToken();
	const linkId = createTrackingLinkId();
	assert.match(token, /^[0-9a-f]{36}$/);
	assert.match(linkId, /^[0-9a-f]{24}$/);
	assert.equal(isTrackingToken(token), true);
	assert.equal(isTrackingToken('not-a-token'), false);
	assert.equal(isTrackingLinkId(linkId), true);
	assert.equal(isTrackingLinkId('short'), false);
	assert.equal(normalizeTrackingBaseUrl('https://mail.example.com/path'), 'https://mail.example.com');
	assert.equal(normalizeTrackingBaseUrl('http://localhost:8787/'), 'http://localhost:8787');
	assert.equal(normalizeTrackingBaseUrl('javascript:alert(1)'), '');
	assert.equal(normalizeTrackingBaseUrl(''), '');
});

test('rewrites http links, deduplicates targets, and appends a tracking pixel', () => {
	const ids = ['111111111111111111111111', '222222222222222222222222'];
	let index = 0;
	const html = [
		'<html><body>',
		'<a class="one" href="https://example.com/a?x=1&amp;y=2" target="_blank">A</a>',
		'<a href="mailto:test@example.com">mail</a>',
		'<a href="#top">top</a>',
		'<a href="javascript:alert(1)">js</a>',
		"<a href='http://example.org/b'>B</a>",
		'<a href="https://example.com/a?x=1&amp;y=2">A again</a>',
		'</body></html>'
	].join('');
	const draft = createTrackingDraft(html, 'https://mail.example.com/', {
		createLinkId: () => ids[index++]
	});

	assert.match(draft.token, /^[0-9a-f]{36}$/);
	assert.deepEqual(draft.links, [
		{ linkId: ids[0], originalUrl: 'https://example.com/a?x=1&y=2' },
		{ linkId: ids[1], originalUrl: 'http://example.org/b' }
	]);
	assert.match(draft.trackedHtml, new RegExp(`href="https://mail\\.example\\.com/api/track/click/${draft.token}/${ids[0]}"`));
	assert.match(draft.trackedHtml, new RegExp(`href="https://mail\\.example\\.com/api/track/click/${draft.token}/${ids[1]}"`));
	assert.equal((draft.trackedHtml.match(new RegExp(ids[0], 'g')) || []).length, 2);
	assert.match(draft.trackedHtml, /<a href="mailto:test@example\.com">mail<\/a>/);
	assert.match(draft.trackedHtml, /<a href="#top">top<\/a>/);
	assert.match(draft.trackedHtml, /<a href="javascript:alert\(1\)">js<\/a>/);
	assert.equal((draft.trackedHtml.match(/\/api\/track\/open\//g) || []).length, 1);
	assert.match(draft.trackedHtml, new RegExp(`src="https://mail\\.example\\.com/api/track/open/${draft.token}\\.gif"`));
	assert.ok(draft.trackedHtml.includes(`</body>`));
	assert.ok(draft.trackedHtml.indexOf('/api/track/open/') < draft.trackedHtml.indexOf('</body>'));
});

test('rewrites fragments without a body and skips already-tracked links', () => {
	const base = 'https://mail.example.com';
	const existing = `${base}/api/track/click/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/111111111111111111111111`;
	const draft = createTrackingDraft(`<div><a href="${existing}">already</a><a href="https://example.net/x">new</a></div>`, base);
	assert.equal(draft.links.length, 1);
	assert.equal(draft.links[0].originalUrl, 'https://example.net/x');
	assert.ok(draft.trackedHtml.includes(`href="${existing}"`));
	assert.ok(draft.trackedHtml.endsWith('>'));
	assert.match(draft.trackedHtml, /<img src="https:\/\/mail\.example\.com\/api\/track\/open\/[0-9a-f]+\.gif"/);
	assert.equal(createTrackingDraft('<p>plain</p>', ''), null);
	assert.equal(createTrackingDraft('', base), null);
});
