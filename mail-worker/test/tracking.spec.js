import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dbInit } from '../src/init/init';
import trackingService from '../src/service/tracking-service';
import emailService from '../src/service/email-service';
import settingService from '../src/service/setting-service';
import { emailConst } from '../src/const/entity-const';

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function makeContext(url = 'https://mail.example.com/api/email/send') {
	const store = new Map();
	return {
		env,
		req: {
			url,
			header: () => undefined
		},
		get(key) {
			return store.get(key);
		},
		set(key, value) {
			store.set(key, value);
		}
	};
}

async function insertUser(email) {
	const result = await env.db.prepare(
		"INSERT INTO user (email, type, password, salt) VALUES (?, 1, 'hash', 'salt')"
	).bind(email).run();
	return result.meta.last_row_id;
}

async function insertAccount(userId, email) {
	const result = await env.db.prepare(
		'INSERT INTO account (email, user_id) VALUES (?, ?)'
	).bind(email, userId).run();
	return result.meta.last_row_id;
}

async function insertEmail({ userId, accountId, type = emailConst.type.SEND, content = '<p>Test</p>' }) {
	const result = await env.db.prepare(
		`INSERT INTO email (send_email, account_id, user_id, subject, content, to_email, type, status, is_del)
		 VALUES ('sender@example.com', ?, ?, 'Tracking test', ?, 'recipient@example.com', ?, 2, 0)`
	).bind(accountId, userId, content, type).run();
	return result.meta.last_row_id;
}

beforeEach(async () => {
	await dbInit.init({ env });
	await env.kv.delete('setting:');
	for (const table of [
		'email_tracking_event', 'email_tracking_link', 'email_tracking',
		'email', 'account', 'user', 'attachments', 'star', 'folder', 'mail_rule', 'push_subscription'
	]) {
		try {
			await env.db.prepare(`DELETE FROM ${table}`).run();
		} catch {
			// Migration creates these tables; old test DBs may not have every table yet.
		}
	}
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('email tracking storage and public endpoints', () => {
	it('creates tracking tables and records opens and clicks with IP, UA, and time', async () => {
		const tables = await env.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
		expect(tables.results.map(row => row.name)).toEqual(expect.arrayContaining([
			'email_tracking', 'email_tracking_link', 'email_tracking_event'
		]));
		const linkColumns = (await env.db.prepare('PRAGMA table_info(email_tracking_link)').all()).results.map(row => row.name);
		expect(linkColumns).toContain('link_text');

		const userId = await insertUser('owner@example.com');
		const accountId = await insertAccount(userId, 'owner@example.com');
		const emailId = await insertEmail({ userId, accountId });
		const draft = trackingService.createDraft(
			[
				'<p><a href="https://example.org/first">First link</a></p>',
				'<p><a href="https://example.org/second">Second link</a></p>',
				'<p>Plain URL https://example.org/plain.</p>'
			].join(''),
			'https://mail.example.com'
		);
		expect(draft.links).toHaveLength(3);
		expect(draft.links.map(link => link.linkText)).toEqual([
			'First link', 'Second link', 'https://example.org/plain'
		]);
		await trackingService.saveDraft({
			env
		}, { emailId, userId, baseUrl: 'https://mail.example.com', draft });

		const pixelResponse = await SELF.fetch(
			`https://mail.example.com/api/track/open/${draft.token}.gif`,
			{ headers: { 'cf-connecting-ip': '198.51.100.10', 'user-agent': DESKTOP_UA } }
		);
		expect(pixelResponse.status).toBe(200);
		expect(pixelResponse.headers.get('content-type')).toBe('image/gif');
		expect(pixelResponse.headers.get('cache-control')).toContain('no-store');
		expect((await pixelResponse.arrayBuffer()).byteLength).toBeGreaterThan(30);

		const clickResponse = await SELF.fetch(
			`https://mail.example.com/api/track/click/${draft.token}/${draft.links[1].linkId}`,
			{
				redirect: 'manual',
				headers: { 'cf-connecting-ip': '198.51.100.11', 'user-agent': MOBILE_UA }
			}
		);
		expect(clickResponse.status).toBe(302);
		expect(clickResponse.headers.get('location')).toBe('https://example.org/second');

		const plainClickResponse = await SELF.fetch(
			`https://mail.example.com/api/track/click/${draft.token}/${draft.links[2].linkId}`,
			{
				redirect: 'manual',
				headers: { 'cf-connecting-ip': '198.51.100.12', 'user-agent': MOBILE_UA }
			}
		);
		expect(plainClickResponse.status).toBe(302);
		expect(plainClickResponse.headers.get('location')).toBe('https://example.org/plain');

		// Malformed tokens never create records and redirects stay closed.
		const invalidClick = await SELF.fetch(
			'https://mail.example.com/api/track/click/not-a-token/not-a-link',
			{ redirect: 'manual' }
		);
		expect(invalidClick.status).toBe(404);

		const c = makeContext();
		const tracking = await trackingService.getEmailTracking(c, emailId, userId);
		expect(tracking).toMatchObject({
			tracked: true,
			emailId,
			openCount: 1,
			clickCount: 2,
			uniqueVisitors: 3
		});
		expect(tracking.opens[0]).toMatchObject({
			eventType: 'open',
			ip: '198.51.100.10',
			userAgent: DESKTOP_UA
		});
		expect(tracking.opens[0].createTime).toBeTruthy();
		expect(tracking.opens[0].browser).toContain('Chrome');
		const secondClick = tracking.clicks.find(item => item.url === 'https://example.org/second');
		expect(secondClick).toMatchObject({
			eventType: 'click',
			linkId: draft.links[1].linkId,
			url: 'https://example.org/second',
			linkText: 'Second link',
			ip: '198.51.100.11',
			userAgent: MOBILE_UA
		});
		const plainClick = tracking.clicks.find(item => item.url === 'https://example.org/plain');
		expect(plainClick).toMatchObject({
			linkId: draft.links[2].linkId,
			linkText: 'https://example.org/plain',
			ip: '198.51.100.12'
		});
		expect(tracking.clicks.find(item => item.url === 'https://example.org/first')).toBeUndefined();

		const listed = await trackingService.attachListSummary(c, [
			{ emailId, type: emailConst.type.SEND },
			{ emailId: 999999, type: emailConst.type.SEND },
			{ emailId, type: emailConst.type.RECEIVE }
		]);
		expect(listed[0]).toMatchObject({ tracked: true, openCount: 1, clickCount: 2 });
		expect(listed[1]).toMatchObject({ tracked: false, openCount: 0, clickCount: 0 });
		expect(listed[2].tracked).toBeUndefined();

		await expect(trackingService.getEmailTracking(c, emailId, userId + 1000)).rejects.toThrow();
		await env.db.prepare('UPDATE email SET type = ? WHERE email_id = ?')
			.bind(emailConst.type.RECEIVE, emailId).run();
		await expect(trackingService.getEmailTracking(c, emailId, userId)).rejects.toThrow();
		await env.db.prepare('UPDATE email SET type = ? WHERE email_id = ?')
			.bind(emailConst.type.SEND, emailId).run();

		await trackingService.removeByEmailIds(c, [emailId]);
		const events = await env.db.prepare('SELECT COUNT(*) AS count FROM email_tracking_event').first();
		const links = await env.db.prepare('SELECT COUNT(*) AS count FROM email_tracking_link').first();
		const records = await env.db.prepare('SELECT COUNT(*) AS count FROM email_tracking').first();
		expect(events.count).toBe(0);
		expect(links.count).toBe(0);
		expect(records.count).toBe(0);
	});

	it('keeps tracking records private to the sender', async () => {
		const firstUser = await insertUser('first@example.com');
		const secondUser = await insertUser('second@example.com');
		expect(secondUser).not.toBe(firstUser);
		const accountId = await insertAccount(firstUser, 'first@example.com');
		const emailId = await insertEmail({ userId: firstUser, accountId });
		const c = makeContext();
		await expect(trackingService.getEmailTracking(c, emailId, secondUser)).rejects.toMatchObject({ code: 404 });
	});

	it('redirects from the url parameter without recording after an email is physically deleted', async () => {
		const userId = await insertUser('cleanup@example.com');
		const accountId = await insertAccount(userId, 'cleanup@example.com');
		const emailId = await insertEmail({ userId, accountId });
		const draft = trackingService.createDraft(
			'<p><a href="https://example.org/cleanup?x=1&amp;y=2">Link</a></p>',
			'https://mail.example.com'
		);
		await trackingService.saveDraft({ env }, {
			emailId, userId, baseUrl: 'https://mail.example.com', draft
		});
		await env.db.prepare(
			"INSERT INTO email_tracking_event (email_id, event_type, ip, user_agent) VALUES (?, 'open', '203.0.113.9', 'test')"
		).bind(emailId).run();

		const token = draft.token;
		const link = draft.links[0];
		await emailService.physicsDelete(makeContext(), { emailIds: String(emailId) });
		const counts = await env.db.prepare(
			`SELECT
				(SELECT COUNT(*) FROM email_tracking) AS tracking,
				(SELECT COUNT(*) FROM email_tracking_link) AS links,
				(SELECT COUNT(*) FROM email_tracking_event) AS events`
		).first();
		expect(counts).toEqual({ tracking: 0, links: 0, events: 0 });

		const pixelResponse = await SELF.fetch(`https://mail.example.com/api/track/open/${token}.gif`);
		expect(pixelResponse.status).toBe(200);
		expect(pixelResponse.headers.get('content-type')).toBe('image/gif');
		const clickResponse = await SELF.fetch(
			`https://mail.example.com/api/track/click/${token}/${link.linkId}?url=${encodeURIComponent(link.originalUrl)}`,
			{ redirect: 'manual' }
		);
		expect(clickResponse.status).toBe(302);
		expect(clickResponse.headers.get('location')).toBe(link.originalUrl);
		const afterAccess = await env.db.prepare('SELECT COUNT(*) AS count FROM email_tracking_event').first();
		expect(afterAccess.count).toBe(0);

		const invalidFallback = await SELF.fetch(
			`https://mail.example.com/api/track/click/${token}/${link.linkId}?url=${encodeURIComponent('javascript:alert(1)')}`,
			{ redirect: 'manual' }
		);
		expect(invalidFallback.status).toBe(404);
	});
});

describe('automatic tracking injection on send', () => {
	it('tracks internal sends while keeping the sender copy untracked', async () => {
		const senderId = await insertUser('admin@example.com');
		const senderAccountId = await insertAccount(senderId, 'admin@example.com');
		const recipientId = await insertUser('recipient@example.com');
		await insertAccount(recipientId, 'recipient@example.com');
		const c = makeContext();

		const sent = await emailService.send(c, {
			accountId: senderAccountId,
			name: 'Admin',
			sendType: '',
			receiveEmail: ['recipient@example.com'],
			ccEmail: [],
			bccEmail: [],
			text: 'Hello',
			content: '<p>Open <a href="https://example.org/docs?q=1">docs</a> or https://example.org/plain-path</p>',
			subject: 'Internal tracked email',
			attachments: []
		}, senderId);

		expect(Array.isArray(sent)).toBe(true);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ tracked: true, openCount: 0, clickCount: 0 });
		const sentId = sent[0].emailId;
		const savedSent = await env.db.prepare('SELECT content, type FROM email WHERE email_id = ?').bind(sentId).first();
		expect(savedSent.type).toBe(emailConst.type.SEND);
		expect(savedSent.content).not.toContain('/api/track/');
		expect(savedSent.content).toContain('https://example.org/docs?q=1');

		const trackingRecord = await env.db.prepare('SELECT token FROM email_tracking WHERE email_id = ?').bind(sentId).first();
		expect(trackingRecord?.token).toMatch(/^[0-9a-f]{36}$/);
		const linkRecords = await env.db.prepare(
			'SELECT original_url, link_text FROM email_tracking_link WHERE email_id = ? ORDER BY rowid'
		).bind(sentId).all();
		expect(linkRecords.results).toEqual([
			{ original_url: 'https://example.org/docs?q=1', link_text: 'docs' },
			{ original_url: 'https://example.org/plain-path', link_text: 'https://example.org/plain-path' }
		]);

		const inbox = await env.db.prepare(
			'SELECT content FROM email WHERE user_id = ? AND type = ? ORDER BY email_id DESC LIMIT 1'
		).bind(recipientId, emailConst.type.RECEIVE).first();
		expect(inbox.content).toContain(`/api/track/open/${trackingRecord.token}.gif`);
		expect(inbox.content).toContain(`/api/track/click/${trackingRecord.token}/`);
		expect(inbox.content).not.toContain('href="https://example.org/docs?q=1"');

		await SELF.fetch(`https://mail.example.com/api/track/open/${trackingRecord.token}.gif`, {
			headers: { 'cf-connecting-ip': '203.0.113.8', 'user-agent': DESKTOP_UA }
		});
		const data = await trackingService.getEmailTracking(makeContext(), sentId, senderId);
		expect(data.tracked).toBe(true);
		expect(data.openCount).toBe(1);
		expect(data.opens[0].ip).toBe('203.0.113.8');
	});

	it('injects tracking into Resend messages and uses a separate token per recipient when sending separately', async () => {
		const senderId = await insertUser('admin@example.com');
		const senderAccountId = await insertAccount(senderId, 'admin@example.com');
		const setup = makeContext();
		await settingService.set(setup, { resendTokens: { 'example.com': 're_test_key' } });

		const requests = [];
		vi.stubGlobal('fetch', async (url, init) => {
			const body = JSON.parse(init.body);
			requests.push({ url: String(url), body });
			if (String(url).endsWith('/emails/batch')) {
				return new Response(JSON.stringify({ data: body.map((_, index) => ({ id: `batch-${index}` })) }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ id: 'single-message-id' }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		});

		const c = makeContext();
		const single = await emailService.send(c, {
			accountId: senderAccountId,
			name: 'Admin',
			sendType: '',
			receiveEmail: ['outside@external.test'],
			ccEmail: [],
			bccEmail: [],
			text: 'Hello external',
			content: '<p>Visit <a href="https://example.net/landing">our site</a></p>',
			subject: 'External tracked email',
			attachments: []
		}, senderId);
		expect(single).toHaveLength(1);
		expect(single[0]).toMatchObject({ tracked: true, openCount: 0, clickCount: 0 });
		expect(requests).toHaveLength(1);
		expect(requests[0].url).toBe('https://api.resend.com/emails');
		const singleHtml = requests[0].body.html;
		expect(singleHtml).toContain('/api/track/open/');
		expect(singleHtml).toContain('/api/track/click/');
		expect(singleHtml).not.toContain('href="https://example.net/landing"');
		const singleSaved = await env.db.prepare('SELECT content FROM email WHERE email_id = ?').bind(single[0].emailId).first();
		expect(singleSaved.content).not.toContain('/api/track/');
		const singleTracking = await env.db.prepare('SELECT token FROM email_tracking WHERE email_id = ?').bind(single[0].emailId).first();
		expect(singleHtml).toContain(singleTracking.token);

		requests.length = 0;
		const separateResult = await emailService.send(makeContext(), {
			accountId: senderAccountId,
			name: 'Admin',
			sendType: '',
			receiveEmail: ['one@external.test', 'two@external.test'],
			ccEmail: [],
			bccEmail: [],
			text: 'Hello separate',
			content: '<p>Separate <a href="https://example.net/one">link</a></p>',
			subject: 'Separate tracked email',
			attachments: [],
			manyType: 'divide'
		}, senderId);
		const separate = separateResult.emails;
		expect(separateResult.error).toBe('');
		expect(separate).toHaveLength(2);
		expect(separate[0]).toMatchObject({ tracked: true, openCount: 0, clickCount: 0 });
		expect(separate[1]).toMatchObject({ tracked: true, openCount: 0, clickCount: 0 });
		expect(requests).toHaveLength(1);
		expect(requests[0].url).toBe('https://api.resend.com/emails/batch');
		expect(requests[0].body).toHaveLength(2);
		expect(requests[0].body[0].html).not.toBe(requests[0].body[1].html);
		const firstToken = (requests[0].body[0].html.match(/\/api\/track\/open\/([0-9a-f]{36})\.gif/) || [])[1];
		const secondToken = (requests[0].body[1].html.match(/\/api\/track\/open\/([0-9a-f]{36})\.gif/) || [])[1];
		expect(firstToken).toBeTruthy();
		expect(secondToken).toBeTruthy();
		expect(firstToken).not.toBe(secondToken);
		const tokens = await env.db.prepare(
			'SELECT email_id, token FROM email_tracking WHERE email_id IN (?, ?) ORDER BY email_id'
		).bind(separate[0].emailId, separate[1].emailId).all();
		expect(tokens.results.map(row => row.token)).toEqual([firstToken, secondToken]);
		expect(separate[0].content).not.toContain('/api/track/');
		expect(separate[1].content).not.toContain('/api/track/');
	});
});
