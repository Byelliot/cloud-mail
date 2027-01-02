import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import orm from '../entity/orm';
import email from '../entity/email';
import account from '../entity/account';
import {
	emailTracking,
	emailTrackingLink,
	emailTrackingEvent
} from '../entity/email-tracking';
import { emailConst, isDel } from '../const/entity-const';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';
import domainUtils from '../utils/domain-uitls';
import { parseUserAgent } from '../utils/req-utils';
import {
	createTrackingDraft,
	isTrackingLinkId,
	isTrackingToken,
	normalizeTrackingBaseUrl
} from '../utils/tracking-utils';

function eventContext(c) {
	const headers = c.req;
	const cfIp = headers.header('cf-connecting-ip');
	const forwarded = headers.header('x-forwarded-for');
	const ip = String(
		cfIp || (forwarded ? forwarded.split(',')[0].trim() : headers.header('x-real-ip')) || 'Unknown'
	).trim().slice(0, 64) || 'Unknown';
	const userAgent = String(headers.header('user-agent') || '').slice(0, 512);
	return { ip, userAgent };
}

function normalizeIds(values) {
	return [...new Set((Array.isArray(values) ? values : String(values ?? '').split(','))
		.map(Number)
		.filter(Number.isSafeInteger))];
}

const trackingService = {
	createDraft(html, baseUrl) {
		return createTrackingDraft(html, baseUrl);
	},

	resolveBaseUrl(c, customDomain) {
		const customBase = normalizeTrackingBaseUrl(domainUtils.toOssDomain(String(customDomain || '').trim()));
		if (customBase) return customBase;
		try {
			return normalizeTrackingBaseUrl(new URL(c.req.url).origin);
		} catch {
			return '';
		}
	},

	async saveDraft(c, { emailId, userId, baseUrl, draft }) {
		if (!draft) return;
		const normalizedBase = normalizeTrackingBaseUrl(baseUrl);
		if (!normalizedBase) throw new Error('Invalid tracking base URL');
		const now = new Date().toISOString();
		const statements = [
			c.env.db.prepare(
				'INSERT INTO email_tracking (email_id, user_id, token, base_url, create_time) VALUES (?, ?, ?, ?, ?)'
			).bind(emailId, userId, draft.token, normalizedBase, now)
		];
		for (const link of draft.links) {
			statements.push(
				c.env.db.prepare(
					'INSERT INTO email_tracking_link (link_id, email_id, original_url, link_text, create_time) VALUES (?, ?, ?, ?, ?)'
				).bind(link.linkId, emailId, link.originalUrl, link.linkText || '', now)
			);
		}
		await c.env.db.batch(statements);
	},

	async recordEvent(c, emailId, eventType, linkId) {
		const { ip, userAgent } = eventContext(c);
		await orm(c).insert(emailTrackingEvent).values({
			emailId,
			linkId: linkId || null,
			eventType,
			ip,
			userAgent,
			createTime: new Date().toISOString()
		}).run();
	},

	async recordOpen(c, token) {
		if (!isTrackingToken(token)) return false;
		const tracking = await orm(c).select({ emailId: emailTracking.emailId })
			.from(emailTracking)
			.where(eq(emailTracking.token, token))
			.get();
		if (!tracking) return false;
		try {
			await this.recordEvent(c, tracking.emailId, 'open', null);
			return true;
		} catch (error) {
			console.error('记录邮件打开事件失败:', error.message || 'unknown error');
			return false;
		}
	},

	async recordClick(c, token, linkId) {
		if (!isTrackingToken(token) || !isTrackingLinkId(linkId)) return null;
		const tracking = await orm(c).select({ emailId: emailTracking.emailId })
			.from(emailTracking)
			.where(eq(emailTracking.token, token))
			.get();
		if (!tracking) return null;
		const link = await orm(c).select({ originalUrl: emailTrackingLink.originalUrl })
			.from(emailTrackingLink)
			.where(and(
				eq(emailTrackingLink.emailId, tracking.emailId),
				eq(emailTrackingLink.linkId, linkId)
			))
			.get();
		if (!link?.originalUrl) return null;
		try {
			await this.recordEvent(c, tracking.emailId, 'click', linkId);
		} catch (error) {
			console.error('记录邮件点击事件失败:', error.message || 'unknown error');
		}
		return link.originalUrl;
	},

	async getEmailTracking(c, rawEmailId, userId) {
		const emailId = Number(rawEmailId);
		if (!Number.isSafeInteger(emailId) || emailId <= 0) {
			throw new BizError(t('mailNotFound'), 404);
		}
		const emailRow = await orm(c).select({ emailId: email.emailId })
			.from(email)
			.innerJoin(account, eq(account.accountId, email.accountId))
			.where(and(
				eq(email.emailId, emailId),
				eq(email.userId, userId),
				eq(email.type, emailConst.type.SEND),
				eq(account.userId, userId),
				eq(account.isDel, isDel.NORMAL),
				inArray(email.isDel, [isDel.NORMAL, emailConst.TRASH])
			))
			.get();
		if (!emailRow) {
			throw new BizError(t('mailNotFound'), 404);
		}

		const tracking = await orm(c).select().from(emailTracking)
			.where(eq(emailTracking.emailId, emailId))
			.get();
		if (!tracking) {
			return {
				tracked: false,
				emailId,
				createTime: null,
				openCount: 0,
				clickCount: 0,
				uniqueVisitors: 0,
				opens: [],
				clicks: []
			};
		}

		const [events, links] = await Promise.all([
			orm(c).select().from(emailTrackingEvent)
				.where(eq(emailTrackingEvent.emailId, emailId))
				.orderBy(desc(emailTrackingEvent.eventId))
				.all(),
			orm(c).select().from(emailTrackingLink)
				.where(eq(emailTrackingLink.emailId, emailId))
				.all()
		]);
		const linkMap = new Map(links.map(link => [link.linkId, {
			url: link.originalUrl,
			text: link.linkText || ''
		}]));
		const formatted = events.map(event => {
			const parsed = parseUserAgent(event.userAgent);
			return {
				eventId: event.eventId,
				eventType: event.eventType,
				linkId: event.linkId || null,
				url: event.linkId ? linkMap.get(event.linkId)?.url || '' : '',
				linkText: event.linkId ? linkMap.get(event.linkId)?.text || '' : '',
				ip: event.ip,
				userAgent: event.userAgent,
				browser: parsed.browser,
				os: parsed.os,
				device: parsed.device,
				createTime: event.createTime
			};
		});
		const opens = formatted.filter(event => event.eventType === 'open');
		const clicks = formatted.filter(event => event.eventType === 'click');
		const uniqueVisitors = new Set(
			formatted.map(event => event.ip).filter(ip => ip && ip !== 'Unknown')
		).size;

		return {
			tracked: true,
			emailId,
			createTime: tracking.createTime,
			openCount: opens.length,
			clickCount: clicks.length,
			uniqueVisitors,
			opens,
			clicks
		};
	},

	async attachListSummary(c, list) {
		const sentIds = list
			.filter(item => Number(item.type) === emailConst.type.SEND)
			.map(item => item.emailId);
		if (!sentIds.length) return list;

		const rows = await orm(c).select({
			emailId: emailTracking.emailId,
			openCount: sql`sum(case when ${emailTrackingEvent.eventType} = 'open' then 1 else 0 end)`,
			clickCount: sql`sum(case when ${emailTrackingEvent.eventType} = 'click' then 1 else 0 end)`
		}).from(emailTracking)
			.leftJoin(emailTrackingEvent, eq(emailTrackingEvent.emailId, emailTracking.emailId))
			.where(inArray(emailTracking.emailId, sentIds))
			.groupBy(emailTracking.emailId)
			.all();
		const stats = new Map(rows.map(row => [row.emailId, {
			openCount: Number(row.openCount) || 0,
			clickCount: Number(row.clickCount) || 0
		}]));

		for (const item of list) {
			if (Number(item.type) !== emailConst.type.SEND) continue;
			const stat = stats.get(item.emailId);
			item.tracked = Boolean(stat);
			item.openCount = stat?.openCount || 0;
			item.clickCount = stat?.clickCount || 0;
		}
		return list;
	},

	async removeByEmailIds(c, values) {
		const ids = normalizeIds(values);
		if (!ids.length) return;
		const db = orm(c);
		await db.delete(emailTrackingEvent).where(inArray(emailTrackingEvent.emailId, ids)).run();
		await db.delete(emailTrackingLink).where(inArray(emailTrackingLink.emailId, ids)).run();
		await db.delete(emailTracking).where(inArray(emailTracking.emailId, ids)).run();
	},

	async removeByUserIds(c, userIds) {
		const ids = normalizeIds(userIds);
		if (!ids.length) return;
		const rows = await orm(c).select({ emailId: emailTracking.emailId })
			.from(emailTracking)
			.where(inArray(emailTracking.userId, ids))
			.all();
		if (rows.length) {
			await this.removeByEmailIds(c, rows.map(row => row.emailId));
		}
	}
};

export default trackingService;
