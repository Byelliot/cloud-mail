import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createTrackingDraft,
	createTrackingLinkId,
	createTrackingToken,
	isTrackingLinkId,
	isTrackingToken,
	normalizeTrackingBaseUrl,
	normalizeTrackingTargetUrl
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
	assert.equal(normalizeTrackingTargetUrl(' https://example.org/a?x=1&y=2 '), 'https://example.org/a?x=1&y=2');
	assert.equal(normalizeTrackingTargetUrl('javascript:alert(1)'), '');
	assert.equal(normalizeTrackingTargetUrl(''), '');
});

test('rewrites every html link occurrence and appends a tracking pixel', () => {
	const ids = ['111111111111111111111111', '222222222222222222222222', '333333333333333333333333'];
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
		{ linkId: ids[0], originalUrl: 'https://example.com/a?x=1&y=2', linkText: 'A' },
		{ linkId: ids[1], originalUrl: 'http://example.org/b', linkText: 'B' },
		{ linkId: ids[2], originalUrl: 'https://example.com/a?x=1&y=2', linkText: 'A again' }
	]);
	const clickUrl = (linkId, originalUrl) =>
		`https://mail.example.com/api/track/click/${draft.token}/${linkId}?url=${encodeURIComponent(originalUrl)}`;
	assert.ok(draft.trackedHtml.includes(`href="${clickUrl(ids[0], 'https://example.com/a?x=1&y=2')}"`));
	assert.ok(draft.trackedHtml.includes(`href="${clickUrl(ids[1], 'http://example.org/b')}"`));
	assert.ok(draft.trackedHtml.includes(`href="${clickUrl(ids[2], 'https://example.com/a?x=1&y=2')}"`));
	assert.equal((draft.trackedHtml.match(/\/api\/track\/click\//g) || []).length, 3);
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

test('turns bare urls outside anchors into tracked links without touching tags or raw text', () => {
	const ids = [
		'111111111111111111111111',
		'222222222222222222222222',
		'333333333333333333333333',
		'444444444444444444444444',
		'555555555555555555555555'
	];
	let index = 0;
	const html = [
		'<div title="https://not-a-link.example/attr">',
		'<p>First https://example.org/docs?q=1&amp;lang=zh, then https://example.org/two.</p>',
		'<p><a href="https://example.org/in-anchor">https://example.org/inside-anchor-text</a></p>',
		'<script>const url = "https://example.org/in-script";</script>',
		'<!-- https://example.org/in-comment -->',
		'<p>中文链接（https://example.org/三）和 https://example.org/end</p>',
		'</div>'
	].join('');
	const draft = createTrackingDraft(html, 'https://mail.example.com', {
		createLinkId: () => ids[index++]
	});

	assert.deepEqual(draft.links.map(link => link.originalUrl), [
		'https://example.org/in-anchor',
		'https://example.org/docs?q=1&lang=zh',
		'https://example.org/two',
		'https://example.org/%E4%B8%89',
		'https://example.org/end'
	]);
	assert.deepEqual(draft.links.map(link => link.linkText), [
		'https://example.org/inside-anchor-text',
		'https://example.org/docs?q=1&lang=zh',
		'https://example.org/two',
		'https://example.org/三',
		'https://example.org/end'
	]);
	assert.match(draft.trackedHtml, /title="https:\/\/not-a-link\.example\/attr"/);
	assert.match(draft.trackedHtml, /<a href="https:\/\/mail\.example\.com\/api\/track\/click\/[^"]+">https:\/\/example\.org\/docs\?q=1&amp;lang=zh<\/a>,/);
	assert.match(draft.trackedHtml, /<a href="https:\/\/mail\.example\.com\/api\/track\/click\/[^"]+">https:\/\/example\.org\/two<\/a>\./);
	assert.match(draft.trackedHtml, /https:\/\/example\.org\/inside-anchor-text<\/a>/);
	assert.match(draft.trackedHtml, /const url = "https:\/\/example\.org\/in-script";/);
	assert.match(draft.trackedHtml, /<!-- https:\/\/example\.org\/in-comment -->/);
	assert.match(draft.trackedHtml, /（<a href="https:\/\/mail\.example\.com\/api\/track\/click\/[^"]+">https:\/\/example\.org\/三<\/a>）/);
});
