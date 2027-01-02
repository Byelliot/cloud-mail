import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dbInit } from '../src/init/init';
import emailService from '../src/service/email-service';
import settingService from '../src/service/setting-service';
import threadService from '../src/service/thread-service';
import { emailConst, isDel } from '../src/const/entity-const';

function makeContext(url = 'https://mail.example.com/api/email/send') {
	const store = new Map();
	return {
		env,
		req: {
			url,
			header: () => undefined
		},
		get: key => store.get(key),
		set: (key, value) => store.set(key, value)
	};
}

async function insertUser(address) {
	const result = await env.db.prepare(
		"INSERT INTO user (email, type, password, salt) VALUES (?, 1, 'hash', 'salt')"
	).bind(address).run();
	return result.meta.last_row_id;
}

async function insertAccount(userId, address) {
	const result = await env.db.prepare(
		'INSERT INTO account (email, user_id) VALUES (?, ?)'
	).bind(address, userId).run();
	return result.meta.last_row_id;
}

async function receiveIncoming(userId, accountId, overrides = {}) {
	const c = makeContext();
	const params = {
		userId,
		accountId,
		toEmail: 'admin@example.com',
		toName: 'Admin',
		sendEmail: 'bob@external.test',
		name: 'Bob',
		senderEmail: 'Bob <bob@external.test>',
		subject: 'Project Falcon',
		summary: 'Hello from Bob',
		content: '<p>Hello from Bob</p>',
		text: 'Hello from Bob',
		cc: '[]',
		bcc: '[]',
		recipient: JSON.stringify([{ address: 'admin@example.com', name: 'Admin' }]),
		type: emailConst.type.RECEIVE,
		status: emailConst.status.RECEIVE,
		unread: emailConst.unread.UNREAD,
		isDel: isDel.NORMAL,
		folderId: 0,
		autoReply: 0,
		messageId: '',
		inReplyTo: '',
		relation: '',
		...overrides
	};
	return emailService.receive(c, params, [], 'https://mail.example.com');
}

async function insertRawEmail({
	userId,
	accountId,
	type,
	from,
	to,
	subject,
	createTime,
	messageId = '',
	inReplyTo = '',
	relation = '',
	recipient = '[]',
	threadId = '',
	message = '',
	autoReply = 0
}) {
	const result = await env.db.prepare(
		`INSERT INTO email (
			send_email, sender_email, name, account_id, user_id, subject, summary,
			content, text, to_email, recipient, cc, bcc, type, status, unread,
			is_del, thread_id, message_id, in_reply_to, relation, create_time, auto_reply, message
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	).bind(
		from, from, from.split('@')[0], accountId, userId, subject, `Summary of ${subject}`,
		`<p>${subject}</p>`, subject, to, recipient, type, emailConst.status.RECEIVE, emailConst.unread.READ,
		isDel.NORMAL, threadId, messageId, inReplyTo, relation, createTime, autoReply, message
	).run();
	return result.meta.last_row_id;
}

function stubResend({ id = 'resend-1', messageId = '<provider-1@resend.test>' } = {}) {
	const posts = [];
	vi.stubGlobal('fetch', async (url, init = {}) => {
		const target = String(url);
		const method = String(init.method || 'GET').toUpperCase();
		if (target === 'https://api.resend.com/emails' && method === 'POST') {
			posts.push(JSON.parse(init.body));
			return new Response(JSON.stringify({ id }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		if (target === `https://api.resend.com/emails/${id}` && method === 'GET') {
			return new Response(JSON.stringify({ id, message_id: messageId }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		throw new Error(`unexpected request ${method} ${target}`);
	});
	return posts;
}

beforeEach(async () => {
	await dbInit.init({ env });
	await env.kv.delete('setting:');
	for (const table of [
		'email_tracking_event', 'email_tracking_link', 'email_tracking',
		'email', 'star', 'attachments', 'folder', 'mail_rule',
		'account', 'user'
	]) {
		try {
			await env.db.prepare(`DELETE FROM ${table}`).run();
		} catch {
			// 全新测试库可能还没有后续版本才创建的表。
		}
	}
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('mail conversation threads', () => {
	it('links a received mail, my external reply, and the follow-up into one private thread', async () => {
		const userId = await insertUser('admin@example.com');
		const accountId = await insertAccount(userId, 'admin@example.com');
		const c = makeContext();
		await settingService.set(c, { resendTokens: { 'example.com': 're_test_key' } });
		const posts = stubResend();

		const root = await receiveIncoming(userId, accountId, {
			messageId: '<ROOT@External.Test>',
			inReplyTo: '<older@external.test>',
			relation: '<older@external.test> <ROOT@External.Test>',
			subject: 'Project Falcon'
		});
		expect(root.threadId).toMatch(/^thread_/);
		expect(root.messageId).toBe('<ROOT@External.Test>');

		const sentResult = await emailService.send(c, {
			accountId,
			name: 'Admin',
			sendType: 'reply',
			emailId: root.emailId,
			receiveEmail: ['bob@external.test'],
			ccEmail: [],
			bccEmail: [],
			text: 'My reply',
			content: '<p>My reply</p>',
			subject: 'Re: Project Falcon',
			attachments: []
		}, userId);
		const sent = sentResult[0];
		expect(posts).toHaveLength(1);
		expect(posts[0].headers).toMatchObject({
			'in-reply-to': '<ROOT@External.Test>',
			references: '<older@external.test> <ROOT@External.Test>'
		});
		expect(sent.threadId).toBe(root.threadId);
		expect(sent.threadCount).toBe(2);

		const savedSent = await env.db.prepare(
			'SELECT message_id, in_reply_to, relation, thread_id, resend_email_id FROM email WHERE email_id = ?'
		).bind(sent.emailId).first();
		expect(savedSent).toEqual({
			message_id: '<provider-1@resend.test>',
			in_reply_to: '<ROOT@External.Test>',
			relation: '<older@external.test> <ROOT@External.Test>',
			thread_id: root.threadId,
			resend_email_id: 'resend-1'
		});

		const followUp = await receiveIncoming(userId, accountId, {
			subject: 'Re: Project Falcon',
			messageId: '<followup@external.test>',
			inReplyTo: '<provider-1@resend.test>',
			relation: '<older@external.test> <ROOT@External.Test> <provider-1@resend.test>'
		});
		expect(followUp.threadId).toBe(root.threadId);

		const thread = await threadService.getThread(c, { emailId: followUp.emailId }, userId);
		expect(thread.threadId).toBe(root.threadId);
		expect(thread.total).toBe(3);
		expect(thread.messages.map(item => item.emailId)).toEqual([
			root.emailId, sent.emailId, followUp.emailId
		]);
		expect(thread.messages.map(item => item.type)).toEqual([
			emailConst.type.RECEIVE,
			emailConst.type.SEND,
			emailConst.type.RECEIVE
		]);
		expect(thread.messages[1]).toMatchObject({ tracked: true, openCount: 0, clickCount: 0 });
		expect(thread.hasMore).toBe(false);

		const inbox = await emailService.list(c, {
			accountId, type: emailConst.type.RECEIVE, size: 10, timeSort: 0, allReceive: 0
		}, userId);
		expect(inbox.total).toBe(1);
		expect(inbox.list).toHaveLength(1);
		expect(inbox.list[0]).toMatchObject({
			emailId: root.emailId,
			threadId: root.threadId,
			threadCount: 3,
			threadOwnReplyCount: 1,
			threadUnreadCount: 2,
			threadLastEmailId: followUp.emailId,
			threadParticipants: ['Bob'],
			unread: emailConst.unread.UNREAD
		});

		const sentList = await emailService.list(c, {
			accountId, type: emailConst.type.SEND, size: 10, timeSort: 0
		}, userId);
		expect(sentList.list).toHaveLength(1);
		expect(sentList.list[0]).toMatchObject({
			emailId: sent.emailId,
			threadId: root.threadId,
			threadCount: 3,
			threadOwnReplyCount: 1,
			threadParticipants: ['Bob'],
			threadRootSubject: 'Project Falcon',
			threadRootCreateTime: root.createTime
		});

		// 新回信缺失回复头时，仅在明确的 Re: 回复且主题、对方地址匹配时保守接回原会话。
		const fallbackFollowUp = await receiveIncoming(userId, accountId, {
			subject: 'Re: Project Falcon',
			messageId: '<fallback@external.test>'
		});
		expect(fallbackFollowUp.threadId).toBe(root.threadId);
		const fallbackThread = await threadService.getThread(c, { emailId: fallbackFollowUp.emailId }, userId);
		expect(fallbackThread.total).toBe(4);
		const unrelatedNewMail = await receiveIncoming(userId, accountId, {
			subject: 'Project Falcon',
			messageId: '<unrelated@external.test>'
		});
		expect(unrelatedNewMail.threadId).not.toBe(root.threadId);

		const otherUserId = await insertUser('other@example.com');
		const otherAccountId = await insertAccount(otherUserId, 'other@example.com');
		await expect(threadService.getThread(c, { emailId: root.emailId }, otherUserId))
			.rejects.toMatchObject({ code: 404 });
		await expect(emailService.send(c, {
			accountId: otherAccountId,
			name: 'Other',
			sendType: 'reply',
			emailId: root.emailId,
			receiveEmail: ['bob@external.test'],
			text: 'should fail',
			content: '<p>should fail</p>',
			subject: 'Re: Project Falcon',
			attachments: []
		}, otherUserId)).rejects.toThrow();

		// thread_id 可以因站内投递在多个用户副本上相同，但查询绝不能跨用户返回邮件。
		const otherEmailId = await insertRawEmail({
			userId: otherUserId,
			accountId: otherAccountId,
			type: emailConst.type.RECEIVE,
			from: 'carol@external.test',
			to: 'other@example.com',
			subject: 'Private other thread',
			createTime: '2026-01-03 10:00:00',
			messageId: '<other@external.test>',
			threadId: root.threadId
		});
		const otherThread = await threadService.getThread(c, { emailId: otherEmailId }, otherUserId);
		expect(otherThread.total).toBe(1);
		expect(otherThread.messages.map(item => item.emailId)).toEqual([otherEmailId]);
	});

	it('propagates a stable thread and message id through internal delivery', async () => {
		const adminId = await insertUser('admin@example.com');
		const adminAccountId = await insertAccount(adminId, 'admin@example.com');
		const recipientId = await insertUser('bob@example.com');
		const recipientAccountId = await insertAccount(recipientId, 'bob@example.com');
		const c = makeContext();

		const sentResult = await emailService.send(c, {
			accountId: adminAccountId,
			name: 'Admin',
			sendType: '',
			receiveEmail: ['bob@example.com'],
			ccEmail: [],
			bccEmail: [],
			text: 'Internal hello',
			content: '<p>Internal hello</p>',
			subject: 'Internal thread',
			attachments: []
		}, adminId);
		const sent = sentResult[0];
		expect(sent.threadId).toMatch(/^thread_/);
		expect(sent.messageId).toMatch(/^<[0-9a-f-]+\.[a-z0-9]+@example\.com>$/);
		const inbox = await env.db.prepare(
			'SELECT email_id, thread_id, message_id, in_reply_to, relation, type FROM email WHERE user_id = ? AND type = ?'
		).bind(recipientId, emailConst.type.RECEIVE).first();
		expect(inbox).toMatchObject({
			thread_id: sent.threadId,
			message_id: sent.messageId,
			in_reply_to: '',
			relation: '',
			type: emailConst.type.RECEIVE
		});
		expect(inbox.email_id).not.toBe(sent.emailId);

		const sentRow = await env.db.prepare(
			'SELECT thread_id, message_id FROM email WHERE email_id = ?'
		).bind(sent.emailId).first();
		expect(sentRow).toMatchObject({
			thread_id: sent.threadId,
			message_id: sent.messageId
		});
		expect(sent.threadCount).toBe(1);
		const recipientThread = await threadService.getThread(c, { emailId: inbox.email_id }, recipientId);
		expect(recipientThread.total).toBe(1);
		const adminThread = await threadService.getThread(c, { emailId: sent.emailId }, adminId);
		expect(adminThread.total).toBe(1);
	});

	it('keeps separately delivered replies in the parent thread', async () => {
		const userId = await insertUser('admin@example.com');
		const accountId = await insertAccount(userId, 'admin@example.com');
		const setup = makeContext();
		await settingService.set(setup, { resendTokens: { 'example.com': 're_test_key' } });
		const requests = [];
		vi.stubGlobal('fetch', async (url, init = {}) => {
			requests.push({ url: String(url), method: String(init.method || 'GET').toUpperCase(), body: init.body ? JSON.parse(init.body) : null });
			return new Response(JSON.stringify({ data: [{ id: 'batch-1' }, { id: 'batch-2' }] }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		});

		const root = await receiveIncoming(userId, accountId, {
			messageId: '<batch-root@external.test>',
			subject: 'Separate reply'
		});
		const result = await emailService.send(makeContext(), {
			accountId,
			name: 'Admin',
			sendType: 'reply',
			emailId: root.emailId,
			receiveEmail: ['bob@external.test', 'carol@external.test'],
			ccEmail: [],
			bccEmail: [],
			text: 'Reply separately',
			content: '<p>Reply separately</p>',
			subject: 'Re: Separate reply',
			attachments: [],
			manyType: 'divide'
		}, userId);
		expect(result.error).toBe('');
		expect(result.emails).toHaveLength(2);
		expect(requests).toHaveLength(1);
		expect(requests[0].url).toBe('https://api.resend.com/emails/batch');
		expect(requests[0].body.every(item => item.headers['in-reply-to'] === '<batch-root@external.test>')).toBe(true);
		expect(requests[0].body.every(item => item.headers.references === '<batch-root@external.test>')).toBe(true);
		expect(result.emails.map(item => item.threadId)).toEqual([root.threadId, root.threadId]);
		expect(new Set(result.emails.map(item => item.emailId)).size).toBe(2);

		const thread = await threadService.getThread(makeContext(), { emailId: root.emailId }, userId);
		expect(thread.total).toBe(3);
		expect(thread.messages.map(item => item.emailId)).toEqual([
			root.emailId, result.emails[0].emailId, result.emails[1].emailId
		]);
		const stored = await env.db.prepare(
			'SELECT email_id, thread_id, in_reply_to, relation FROM email WHERE email_id IN (?, ?) ORDER BY email_id'
		).bind(result.emails[0].emailId, result.emails[1].emailId).all();
		expect(stored.results.every(item => item.thread_id === root.threadId)).toBe(true);
		expect(stored.results.every(item => item.in_reply_to === '<batch-root@external.test>')).toBe(true);
		expect(stored.results.every(item => item.relation === '<batch-root@external.test>')).toBe(true);
	});

	it('backfills exact references first and conservatively joins legacy replies', async () => {
		const userId = await insertUser('admin@example.com');
		const accountId = await insertAccount(userId, 'admin@example.com');
		const otherUserId = await insertUser('carol@example.com');
		const otherAccountId = await insertAccount(otherUserId, 'carol@example.com');
		const bobRecipient = JSON.stringify([{ address: 'bob@external.test', name: 'Bob' }]);

		const original = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Legacy Project', createTime: '2025-12-01 10:00:00',
			messageId: '<LEGACY-ROOT@bob.test>'
		});
		const myOldReply = await insertRawEmail({
			userId, accountId, type: emailConst.type.SEND,
			from: 'admin@example.com', to: 'bob@external.test',
			subject: 'Re: Legacy Project', createTime: '2025-12-01 11:00:00',
			messageId: '', inReplyTo: '<LEGACY-ROOT@bob.test>',
			relation: '<LEGACY-ROOT@bob.test>', recipient: bobRecipient
		});
		const lostFollowUp = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Re: Legacy Project', createTime: '2025-12-02 10:00:00',
			messageId: '<legacy-followup@bob.test>',
			inReplyTo: '<unknown-provider@resend.test>',
			relation: '<unknown-provider@resend.test>'
		});
		const forward = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Fwd: Legacy Project', createTime: '2025-12-02 11:00:00',
			messageId: '<legacy-forward@bob.test>'
		});
		const otherUserMail = await insertRawEmail({
			userId: otherUserId, accountId: otherAccountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'carol@example.com',
			subject: 'Legacy Project', createTime: '2025-12-01 10:00:00',
			messageId: '<LEGACY-ROOT@bob.test>'
		});

		const c = makeContext();
		const changed = await threadService.backfillUser(c, userId);
		expect(changed).toBeGreaterThanOrEqual(3);
		const rows = (await env.db.prepare(
			'SELECT email_id, thread_id, message_id, in_reply_to, relation FROM email WHERE user_id = ?'
		).bind(userId).all()).results;
		const byId = new Map(rows.map(row => [row.email_id, row]));
		const expectedThread = `thread_${userId}_${original}`;
		expect(byId.get(original).thread_id).toBe(expectedThread);
		expect(byId.get(myOldReply).thread_id).toBe(expectedThread);
		expect(byId.get(lostFollowUp).thread_id).toBe(expectedThread);
		expect(byId.get(forward).thread_id).not.toBe(expectedThread);
		expect(byId.get(original).message_id).toBe('<LEGACY-ROOT@bob.test>');
		expect(byId.get(lostFollowUp).message_id).toBe('<legacy-followup@bob.test>');
		expect(byId.get(forward).thread_id).toMatch(new RegExp(`^thread_${userId}_`));

		const otherRow = await env.db.prepare('SELECT thread_id FROM email WHERE email_id = ?')
			.bind(otherUserMail).first();
		expect(otherRow.thread_id).toBe('');

		const thread = await threadService.getThread(c, { emailId: lostFollowUp }, userId);
		expect(thread.threadId).toBe(expectedThread);
		expect(thread.total).toBe(3);
		expect(thread.messages.map(item => item.emailId)).toEqual([original, myOldReply, lostFollowUp]);
	});

	it('paginates long threads from newest to oldest without duplicates', async () => {
		const userId = await insertUser('admin@example.com');
		const accountId = await insertAccount(userId, 'admin@example.com');
		const threadId = 'thread_pagination_test';
		const ids = [];
		for (let index = 0; index < 25; index += 1) {
			const time = `2026-01-${String(index + 1).padStart(2, '0')} 10:00:00`;
			ids.push(await insertRawEmail({
				userId, accountId, type: emailConst.type.RECEIVE,
				from: 'bob@external.test', to: 'admin@example.com',
				subject: `Thread page ${index + 1}`, createTime: time,
				messageId: `<page-${index + 1}@external.test>`, threadId
			}));
		}
		const c = makeContext();
		const collected = [];
		let result = await threadService.getThread(c, { emailId: ids[0], size: 10 }, userId);
		expect(result.total).toBe(25);
		expect(result.hasMore).toBe(true);
		collected.unshift(...result.messages.map(item => item.emailId));
		result = await threadService.getThread(c, {
			emailId: ids[0], size: 10, ...result.nextCursor
		}, userId);
		expect(result.hasMore).toBe(true);
		collected.unshift(...result.messages.map(item => item.emailId));
		result = await threadService.getThread(c, {
			emailId: ids[0], size: 10, ...result.nextCursor
		}, userId);
		expect(result.hasMore).toBe(false);
		expect(result.nextCursor).toBeNull();
		collected.unshift(...result.messages.map(item => item.emailId));
		expect(collected).toHaveLength(25);
		expect(new Set(collected).size).toBe(25);
		expect(collected).toEqual(ids);
	});

	it('lists one row per conversation, ordered by latest activity, with thread cursors', async () => {
		const userId = await insertUser('admin@example.com');
		const accountId = await insertAccount(userId, 'admin@example.com');
		const first = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Thread A', createTime: '2026-01-01 10:00:00',
			messageId: '<a1@external.test>', threadId: 'thread_list_a'
		});
		const other = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'carol@external.test', to: 'admin@example.com',
			subject: 'Thread B', createTime: '2026-01-02 10:00:00',
			messageId: '<b1@external.test>', threadId: 'thread_list_b'
		});
		const latest = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Re: Thread A', createTime: '2026-01-03 10:00:00',
			messageId: '<a2@external.test>', threadId: 'thread_list_a'
		});
		await env.db.prepare('UPDATE email SET unread = ? WHERE email_id = ?')
			.bind(emailConst.unread.UNREAD, latest).run();

		const c = makeContext();
		const firstPage = await emailService.list(c, {
			accountId, type: emailConst.type.RECEIVE, size: 1, timeSort: 0, allReceive: 0
		}, userId);
		expect(firstPage.total).toBe(2);
		expect(firstPage.list).toHaveLength(1);
		expect(firstPage.list[0]).toMatchObject({
			emailId: first,
			subject: 'Thread A',
			threadCount: 2,
			threadLastEmailId: latest,
			threadParticipants: ['bob'],
			threadUnreadCount: 1,
			unread: emailConst.unread.UNREAD
		});

		const secondPage = await emailService.list(c, {
			accountId, type: emailConst.type.RECEIVE, size: 1, timeSort: 0, allReceive: 0,
			emailId: firstPage.list[0].threadLastEmailId
		}, userId);
		expect(secondPage.list).toHaveLength(1);
		expect(secondPage.list[0]).toMatchObject({
			emailId: other,
			subject: 'Thread B',
			threadCount: 1,
			threadLastEmailId: other
		});
		const thirdPage = await emailService.list(c, {
			accountId, type: emailConst.type.RECEIVE, size: 1, timeSort: 0, allReceive: 0,
			emailId: secondPage.list[0].threadLastEmailId
		}, userId);
		expect(thirdPage.list).toEqual([]);
	});

	it('moves every message in selected conversations to trash for the current user only', async () => {
		const userId = await insertUser('admin@example.com');
		const accountId = await insertAccount(userId, 'admin@example.com');
		const otherUserId = await insertUser('other@example.com');
		const otherAccountId = await insertAccount(otherUserId, 'other@example.com');
		const threadA1 = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Thread delete A', createTime: '2026-01-01 10:00:00',
			messageId: '<del-a1@external.test>', threadId: 'thread_delete_a'
		});
		const threadA2 = await insertRawEmail({
			userId, accountId, type: emailConst.type.SEND,
			from: 'admin@example.com', to: 'bob@external.test',
			subject: 'Re: Thread delete A', createTime: '2026-01-01 11:00:00',
			messageId: '<del-a2@external.test>', threadId: 'thread_delete_a',
			recipient: JSON.stringify([{ address: 'bob@external.test', name: 'Bob' }])
		});
		const threadB = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Thread delete B', createTime: '2026-01-02 10:00:00',
			messageId: '<del-b1@external.test>', threadId: 'thread_delete_b'
		});
		const untouched = await insertRawEmail({
			userId, accountId, type: emailConst.type.RECEIVE,
			from: 'bob@external.test', to: 'admin@example.com',
			subject: 'Keep this thread', createTime: '2026-01-03 10:00:00',
			messageId: '<keep@external.test>', threadId: 'thread_keep'
		});
		const otherUserCopy = await insertRawEmail({
			userId: otherUserId, accountId: otherAccountId, type: emailConst.type.RECEIVE,
			from: 'admin@example.com', to: 'other@example.com',
			subject: 'Other user same thread id', createTime: '2026-01-01 10:00:00',
			messageId: '<other-copy@external.test>', threadId: 'thread_delete_a'
		});

		await emailService.deleteThreads(makeContext(), {
			threadIds: 'thread_delete_a, thread_delete_b'
		}, userId);
		const rows = (await env.db.prepare('SELECT email_id, is_del FROM email').all()).results;
		const byId = new Map(rows.map(row => [row.email_id, row.is_del]));
		expect(byId.get(threadA1)).toBe(emailConst.TRASH);
		expect(byId.get(threadA2)).toBe(emailConst.TRASH);
		expect(byId.get(threadB)).toBe(emailConst.TRASH);
		expect(byId.get(untouched)).toBe(isDel.NORMAL);
		expect(byId.get(otherUserCopy)).toBe(isDel.NORMAL);
	});
});
