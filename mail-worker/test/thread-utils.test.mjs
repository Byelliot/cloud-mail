import test from 'node:test';
import assert from 'node:assert/strict';
import threadUtils from '../src/utils/thread-utils.js';

test('normalizes RFC message ids and reference lists', () => {
	assert.equal(threadUtils.canonicalMessageId(' <ABC@Example.com> '), '<ABC@Example.com>');
	assert.equal(threadUtils.canonicalMessageId('plain-id@example.com'), '<plain-id@example.com>');
	assert.equal(threadUtils.canonicalMessageId('<bad id@example.com>'), '');
	assert.equal(threadUtils.canonicalMessageId(''), '');
	assert.deepEqual(
		threadUtils.canonicalMessageIds('<Root@example.com> <child@example.com>\n<Root@example.com>'),
		['<Root@example.com>', '<child@example.com>']
	);
	assert.deepEqual(threadUtils.canonicalMessageIds(''), []);
});

test('builds complete reply references for new and legacy messages', () => {
	const current = threadUtils.buildReplyThreading({
		messageId: '<current@example.com>',
		inReplyTo: '<parent@example.com>',
		relation: '<root@example.com> <parent@example.com>'
	});
	assert.equal(current.replyToMessageId, '<current@example.com>');
	assert.equal(
		current.references,
		'<root@example.com> <parent@example.com> <current@example.com>'
	);

	const legacy = threadUtils.buildReplyThreading({
		messageId: '',
		inReplyTo: '<root@example.com>',
		relation: '<root@example.com>'
	});
	assert.equal(legacy.replyToMessageId, '<root@example.com>');
	assert.equal(legacy.references, '<root@example.com>');
});

test('normalizes subjects and detects reply/forward prefixes', () => {
	assert.equal(threadUtils.normalizeThreadSubject('Re: Fwd:   Project X  '), 'project x');
	assert.equal(threadUtils.normalizeThreadSubject('回复：转发: 发票'), '发票');
	assert.equal(threadUtils.normalizeThreadSubject('Re[2]: Status'), 'status');
	assert.equal(threadUtils.isReplySubject('RE: hello'), true);
	assert.equal(threadUtils.isReplySubject('回复: hello'), true);
	assert.equal(threadUtils.isReplySubject('hello'), false);
	assert.equal(threadUtils.isForwardSubject('Fwd: hello'), true);
	assert.equal(threadUtils.isForwardSubject('转发：hello'), true);
});

test('creates thread ids, outbound message ids, and normalized addresses', () => {
	const threadId = threadUtils.createThreadId();
	assert.match(threadId, /^thread_[0-9a-f-]{36}$/);
	const messageId = threadUtils.createOutboundMessageId('Admin <admin@Example.COM>');
	assert.match(messageId, /^<[0-9a-f-]+\.[a-z0-9]+@example\.com>$/);
	assert.match(threadUtils.createOutboundMessageId('invalid'), /@cloudmail\.local>$/);
	assert.equal(threadUtils.normalizeAddress('Bob <BOB@Example.com>'), 'bob@example.com');
	assert.equal(threadUtils.normalizeAddress('not-an-address'), '');
});
