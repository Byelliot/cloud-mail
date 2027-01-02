import orm from '../entity/orm';
import email from '../entity/email';
import account from '../entity/account';
import { star } from '../entity/star';
import { emailConst, isDel } from '../const/entity-const';
import { and, asc, count, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';
import threadUtils from '../utils/thread-utils';
import trackingService from './tracking-service';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const FALLBACK_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const BACKFILL_UPDATE_CHUNK = 40;
const THREAD_ID_FILTER_CHUNK = 80;
const FALLBACK_CANDIDATE_LIMIT = 300;

class UnionFind {
	constructor(size) {
		this.parent = Array.from({ length: size }, (_, index) => index);
		this.sizes = new Array(size).fill(1);
		this.strong = Array.from({ length: size }, () => new Set());
	}

	find(value) {
		let root = value;
		while (this.parent[root] !== root) root = this.parent[root];
		let current = value;
		while (this.parent[current] !== current) {
			const next = this.parent[current];
			this.parent[current] = root;
			current = next;
		}
		return root;
	}

	union(left, right, guardStrong = false) {
		let a = this.find(left);
		let b = this.find(right);
		if (a === b) return true;
		if (guardStrong && this.strong[a].size && this.strong[b].size) return false;
		if (this.sizes[a] < this.sizes[b]) [a, b] = [b, a];
		this.parent[b] = a;
		this.sizes[a] += this.sizes[b];
		for (const value of this.strong[b]) this.strong[a].add(value);
		this.strong[b].clear();
		return true;
	}

	addStrong(value, root) {
		this.strong[this.find(value)].add(root);
	}
}

function toSqlTime(timeMs) {
	return new Date(timeMs).toISOString().slice(0, 19).replace('T', ' ');
}

function parseSqlTime(value) {
	if (!value) return 0;
	const normalized = String(value).trim().replace(' ', 'T');
	const timestamp = Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(normalized) ? normalized : `${normalized}Z`);
	return Number.isFinite(timestamp) ? timestamp : 0;
}

function addressesFrom(value) {
	if (value == null || value === '') return [];
	if (Array.isArray(value)) return value.flatMap(addressesFrom);
	if (typeof value === 'object') return addressesFrom(value.address ?? value.email ?? '');
	const text = String(value).trim();
	if (!text) return [];
	if (text.startsWith('[') || text.startsWith('{')) {
		try {
			return addressesFrom(JSON.parse(text));
		} catch {
			return [];
		}
	}
	if (text.includes(',') || text.includes(';')) return text.split(/[,;]+/).flatMap(addressesFrom);
	const address = threadUtils.normalizeAddress(text);
	return address ? [address] : [];
}

function uniqueChunks(values, size) {
	const chunks = [];
	for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
	return chunks;
}

function recipientEntries(value) {
	let parsed = value;
	if (typeof parsed === 'string') {
		try {
			parsed = JSON.parse(parsed);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(parsed)) return [];
	return parsed.map(item => {
		if (typeof item === 'string') return { address: item, name: '' };
		return { address: item?.address || item?.email || '', name: item?.name || '' };
	}).filter(item => threadUtils.normalizeAddress(item.address));
}

function addThreadParticipant(map, address, name, ownAddresses) {
	const normalized = threadUtils.normalizeAddress(address);
	if (!normalized || ownAddresses.has(normalized)) return;
	const label = String(name || '').trim() || normalized.split('@')[0];
	if (!map.has(normalized) || (!map.get(normalized) && label)) map.set(normalized, label);
}

const threadService = {
	toSqlTime,
	parseSqlTime,
	addressesFrom,

	counterpartAddresses(row) {
		if (Number(row.type) === emailConst.type.SEND) {
			return [...new Set([
				...addressesFrom(row.recipient),
				...addressesFrom(row.cc),
				...addressesFrom(row.bcc),
				...addressesFrom(row.toEmail)
			])];
		}
		return [...new Set([
			...addressesFrom(row.sendEmail),
			...addressesFrom(row.senderEmail)
		])];
	},

	isReplyLike(row) {
		return Boolean(Number(row.autoReply) || threadUtils.canonicalMessageId(row.inReplyTo) || threadUtils.isReplySubject(row.subject));
	},

	messageLookupVariants(ids) {
		const variants = [];
		for (const id of ids) {
			variants.push(id, id.slice(1, -1));
			if (variants.length >= 90) break;
		}
		return [...new Set(variants)];
	},

	async backfillUser(c, userId) {
		const numericUserId = Number(userId) || 0;
		if (!numericUserId) return 0;
		const db = orm(c);
		const pending = await db.select({ total: count() }).from(email)
			.where(and(eq(email.userId, numericUserId), eq(email.threadId, '')))
			.get();
		if (!Number(pending?.total)) return 0;

		const rows = await db.select({
			emailId: email.emailId,
			userId: email.userId,
			threadId: email.threadId,
			messageId: email.messageId,
			inReplyTo: email.inReplyTo,
			relation: email.relation,
			subject: email.subject,
			sendEmail: email.sendEmail,
			senderEmail: email.senderEmail,
			toEmail: email.toEmail,
			recipient: email.recipient,
			cc: email.cc,
			bcc: email.bcc,
			type: email.type,
			createTime: email.createTime,
			autoReply: email.autoReply
		}).from(email)
			.where(eq(email.userId, numericUserId))
			.orderBy(asc(email.createTime), asc(email.emailId))
			.all();
		if (!rows.length) return 0;

		const normalized = rows.map(row => ({
			messageId: threadUtils.canonicalMessageId(row.messageId),
			replyIds: threadUtils.canonicalMessageIds([row.inReplyTo, row.relation].join(' ')),
			normalizedSubject: threadUtils.normalizeThreadSubject(row.subject)
		}));
		const exact = new UnionFind(rows.length);
		const messageOwners = new Map();
		const threadOwners = new Map();
		rows.forEach((row, index) => {
			const messageId = normalized[index].messageId;
			if (messageId) {
				if (!messageOwners.has(messageId)) messageOwners.set(messageId, []);
				messageOwners.get(messageId).push(index);
			}
			if (row.threadId) {
				if (!threadOwners.has(row.threadId)) threadOwners.set(row.threadId, []);
				threadOwners.get(row.threadId).push(index);
			}
		});
		for (const indexes of [...messageOwners.values(), ...threadOwners.values()]) {
			for (let index = 1; index < indexes.length; index += 1) exact.union(indexes[0], indexes[index]);
		}
		normalized.forEach((item, index) => {
			for (const reference of item.replyIds) {
				const owners = messageOwners.get(reference);
				if (!owners) continue;
				for (const owner of owners) exact.union(index, owner);
			}
		});

		const exactMembers = new Map();
		rows.forEach((_, index) => {
			const root = exact.find(index);
			if (!exactMembers.has(root)) exactMembers.set(root, []);
			exactMembers.get(root).push(index);
		});
		const groups = new UnionFind(rows.length);
		for (const members of exactMembers.values()) {
			for (let index = 1; index < members.length; index += 1) groups.union(members[0], members[index]);
		}
		for (const [root, members] of exactMembers.entries()) {
			const strong = members.length > 1 || members.some(index => Boolean(rows[index].threadId));
			if (strong) groups.addStrong(members[0], root);
		}

		// 历史回复缺少自己的 Message-ID 时，仅在主题、对方地址和时间都相容时保守兜底；
		// 两个已经由邮件头确认的会话不会被这个启发式规则合并。
		const subjectBuckets = new Map();
		rows.forEach((row, index) => {
			const subject = normalized[index].normalizedSubject;
			if (!subject || threadUtils.isForwardSubject(row.subject)) return;
			for (const address of this.counterpartAddresses(row)) {
				const key = `${subject}\u0000${address}`;
				if (!subjectBuckets.has(key)) subjectBuckets.set(key, []);
				subjectBuckets.get(key).push({ index, time: parseSqlTime(row.createTime) });
			}
		});
		for (const bucket of subjectBuckets.values()) {
			for (let index = 1; index < bucket.length; index += 1) {
				const previous = bucket[index - 1];
				const current = bucket[index];
				if (Math.abs(current.time - previous.time) > FALLBACK_WINDOW_MS) continue;
				if (!this.isReplyLike(rows[previous.index]) && !this.isReplyLike(rows[current.index])) continue;
				groups.union(previous.index, current.index, true);
			}
		}

		const membersByRoot = new Map();
		rows.forEach((_, index) => {
			const root = groups.find(index);
			if (!membersByRoot.has(root)) membersByRoot.set(root, []);
			membersByRoot.get(root).push(index);
		});

		const threadUpdates = new Map();
		let changed = 0;
		for (const members of membersByRoot.values()) {
			const existingThreadId = members.map(index => rows[index].threadId).find(Boolean);
			const minEmailId = Math.min(...members.map(index => rows[index].emailId));
			const targetThreadId = existingThreadId || `thread_${numericUserId}_${minEmailId}`;
			for (const index of members) {
				const row = rows[index];
				if (row.threadId !== targetThreadId) {
					if (!threadUpdates.has(targetThreadId)) threadUpdates.set(targetThreadId, []);
					threadUpdates.get(targetThreadId).push(row.emailId);
					changed += 1;
				}
				const item = normalized[index];
			}
		}

		// 分块批量更新，避免 D1 参数上限，也避免为每封历史邮件单独发起一次请求。
		const updateQueries = [];
		for (const [threadId, emailIds] of threadUpdates.entries()) {
			for (const chunk of uniqueChunks(emailIds, THREAD_ID_FILTER_CHUNK)) {
				updateQueries.push(db.update(email).set({ threadId })
					.where(and(eq(email.userId, numericUserId), inArray(email.emailId, chunk))));
			}
		}
		for (const chunk of uniqueChunks(updateQueries, BACKFILL_UPDATE_CHUNK)) {
			await db.batch(chunk);
		}
		return changed;
	},

	async ensureThreadForEmail(c, row) {
		if (row?.threadId) return row.threadId;
		if (!row?.emailId) return threadUtils.createThreadId();
		const userId = Number(row.userId) || 0;
		if (userId) await this.backfillUser(c, userId);
		const db = orm(c);
		const fresh = await db.select({ threadId: email.threadId }).from(email)
			.where(eq(email.emailId, row.emailId))
			.get();
		if (fresh?.threadId) return fresh.threadId;
		const threadId = threadUtils.createThreadId();
		const condition = userId
			? and(eq(email.emailId, row.emailId), eq(email.userId, userId), eq(email.threadId, ''))
			: and(eq(email.emailId, row.emailId), eq(email.threadId, ''));
		await db.update(email).set({ threadId }).where(condition).run();
		const result = await db.select({ threadId: email.threadId }).from(email)
			.where(eq(email.emailId, row.emailId))
			.get();
		return result?.threadId || threadId;
	},

	async resolveIncomingThread(c, params) {
		const userId = Number(params.userId) || 0;
		if (!userId) return threadUtils.createThreadId();
		await this.backfillUser(c, userId);
		const db = orm(c);
		const subject = String(params.subject || '');
		const sender = threadUtils.normalizeAddress(params.sendEmail || params.senderEmail);
		const primaryReplyId = threadUtils.canonicalMessageId(params.inReplyTo);
		const replyIds = threadUtils.canonicalMessageIds([
			params.inReplyTo,
			params.relation
		].join(' '));
		if (replyIds.length) {
			const lookupIds = this.messageLookupVariants(replyIds.slice(0, 40));
			const known = await db.select({
				emailId: email.emailId,
				threadId: email.threadId,
				messageId: email.messageId
			}).from(email)
				.where(and(eq(email.userId, userId), inArray(email.messageId, lookupIds)))
				.all();
			if (known.length) {
				const nonEmpty = known.filter(item => item.threadId);
				const primary = primaryReplyId
					? nonEmpty.find(item => threadUtils.canonicalMessageId(item.messageId) === primaryReplyId)
					: null;
				const threadId = primary?.threadId
					|| nonEmpty.sort((left, right) => right.emailId - left.emailId)[0]?.threadId
					|| threadUtils.createThreadId();
				const blankIds = known.filter(item => !item.threadId).map(item => item.emailId);
				for (const chunk of uniqueChunks(blankIds, THREAD_ID_FILTER_CHUNK)) {
					await db.update(email).set({ threadId })
						.where(and(eq(email.userId, userId), eq(email.threadId, ''), inArray(email.emailId, chunk)))
						.run();
				}
				return threadId;
			}
		}

		// 邮件客户端没有带回复头时，只对明确的回复且主题、对方地址同时匹配的最近会话兜底。
		if (!sender || !subject || !threadUtils.isReplySubject(subject) || threadUtils.isForwardSubject(subject)) {
			return threadUtils.createThreadId();
		}
		const subjectKey = threadUtils.normalizeThreadSubject(subject);
		if (!subjectKey) return threadUtils.createThreadId();
		const cutoff = toSqlTime(Date.now() - FALLBACK_WINDOW_MS);
		const recent = await db.select({
			emailId: email.emailId,
			threadId: email.threadId,
			subject: email.subject,
			sendEmail: email.sendEmail,
			senderEmail: email.senderEmail,
			toEmail: email.toEmail,
			recipient: email.recipient,
			cc: email.cc,
			bcc: email.bcc,
			type: email.type,
			userId: email.userId
		}).from(email)
			.innerJoin(account, eq(account.accountId, email.accountId))
			.where(and(
				eq(email.userId, userId),
				eq(email.isDel, isDel.NORMAL),
				eq(account.isDel, isDel.NORMAL),
				gte(email.createTime, cutoff)
			))
			.orderBy(desc(email.emailId))
			.limit(FALLBACK_CANDIDATE_LIMIT)
			.all();
		for (const candidate of recent) {
			if (threadUtils.normalizeThreadSubject(candidate.subject) !== subjectKey) continue;
			if (!this.counterpartAddresses(candidate).includes(sender)) continue;
			if (candidate.threadId) return candidate.threadId;
			const threadId = await this.ensureThreadForEmail(c, candidate);
			return threadId;
		}
		return threadUtils.createThreadId();
	},

	async attachListSummary(c, rows, userId, options = {}) {
		const includeParticipants = Boolean(options.includeParticipants);
		if (!Array.isArray(rows) || !rows.length) return rows;
		const threadIds = [...new Set(rows.map(item => item.threadId).filter(Boolean))];
		if (!threadIds.length) {
			for (const item of rows) {
				if (Number(item.type) === emailConst.type.SEND || Number(item.type) === emailConst.type.RECEIVE) {
					item.threadCount = item.threadCount || 1;
					item.threadOwnReplyCount = item.threadOwnReplyCount || 0;
					item.threadUnreadCount = item.threadUnreadCount || 0;
					if (includeParticipants) item.threadParticipants = [];
				}
			}
			return rows;
		}
		const db = orm(c);
		const numericUserId = Number(userId) || 0;
		const accessibleThread = and(
			eq(email.userId, numericUserId),
			eq(email.isDel, isDel.NORMAL),
			eq(account.isDel, isDel.NORMAL),
			inArray(email.threadId, threadIds)
		);
		const [stats, participantRows, ownAccounts] = await Promise.all([
			db.select({
				threadId: email.threadId,
				threadCount: count(),
				ownReplyCount: sql`sum(case when ${email.type} = ${emailConst.type.SEND} then 1 else 0 end)`,
				unreadCount: sql`sum(case when ${email.unread} = ${emailConst.unread.UNREAD} then 1 else 0 end)`
			}).from(email)
				.innerJoin(account, eq(account.accountId, email.accountId))
				.where(accessibleThread)
				.groupBy(email.threadId)
				.all(),
			includeParticipants
				? db.select({
					threadId: email.threadId,
					type: email.type,
					name: email.name,
					subject: email.subject,
					createTime: email.createTime,
					sendEmail: email.sendEmail,
					senderEmail: email.senderEmail,
					recipient: email.recipient,
					cc: email.cc,
					toEmail: email.toEmail
				}).from(email)
					.innerJoin(account, eq(account.accountId, email.accountId))
					.where(accessibleThread)
					.orderBy(asc(email.emailId))
					.all()
				: Promise.resolve([]),
			includeParticipants
				? db.select({ email: account.email }).from(account).where(and(
					eq(account.userId, numericUserId),
					eq(account.isDel, isDel.NORMAL)
				)).all()
				: Promise.resolve([])
		]);
		const byThread = new Map(stats.map(item => [item.threadId, {
			threadCount: Number(item.threadCount) || 0,
			ownReplyCount: Number(item.ownReplyCount) || 0,
			unreadCount: Number(item.unreadCount) || 0
		}]));
		const participantNames = new Map();
		const threadRoots = new Map();
		if (includeParticipants) {
			const ownAddresses = new Set(ownAccounts.map(item => threadUtils.normalizeAddress(item.email)).filter(Boolean));
			for (const row of participantRows) {
				if (!threadRoots.has(row.threadId)) {
					threadRoots.set(row.threadId, { subject: row.subject, createTime: row.createTime });
				}
				if (!participantNames.has(row.threadId)) participantNames.set(row.threadId, new Map());
				const map = participantNames.get(row.threadId);
				if (Number(row.type) === emailConst.type.SEND) {
					const recipients = [...recipientEntries(row.recipient), ...recipientEntries(row.cc)];
					if (!recipients.length) {
						for (const address of addressesFrom(row.toEmail)) {
							addThreadParticipant(map, address, '', ownAddresses);
						}
					} else {
						for (const recipient of recipients) {
							addThreadParticipant(map, recipient.address, recipient.name, ownAddresses);
						}
					}
				} else {
					addThreadParticipant(map, row.sendEmail || row.senderEmail, row.name, ownAddresses);
				}
			}
		}
		for (const item of rows) {
			if (Number(item.type) !== emailConst.type.SEND && Number(item.type) !== emailConst.type.RECEIVE) continue;
			const stat = byThread.get(item.threadId);
			item.threadCount = stat?.threadCount || 1;
			item.threadOwnReplyCount = stat?.ownReplyCount || 0;
			item.threadUnreadCount = stat?.unreadCount || 0;
			if (!item.threadLastEmailId) item.threadLastEmailId = item.emailId;
			if (includeParticipants) {
				const names = [...(participantNames.get(item.threadId)?.values() || [])];
				item.threadParticipants = names.length > 4
					? [...names.slice(0, 4), `+${names.length - 4}`]
					: names;
				const root = threadRoots.get(item.threadId);
				item.threadRootSubject = root?.subject ?? item.subject;
				item.threadRootCreateTime = root?.createTime ?? item.createTime;
			}
		}
		return rows;
	},

	async getThread(c, params = {}, userId) {
		const numericUserId = Number(userId) || 0;
		const sourceEmailId = Number(params.emailId);
		if (!numericUserId || !Number.isSafeInteger(sourceEmailId) || sourceEmailId <= 0) {
			throw new BizError(t('mailNotFound'), 404);
		}
		await this.backfillUser(c, numericUserId);
		const db = orm(c);
		const activeAccount = eq(account.isDel, isDel.NORMAL);
		const baseAccess = and(
			eq(email.userId, numericUserId),
			eq(email.isDel, isDel.NORMAL),
			activeAccount
		);
		const source = await db.select({
			emailId: email.emailId,
			threadId: email.threadId,
			userId: email.userId
		}).from(email)
			.innerJoin(account, eq(account.accountId, email.accountId))
			.where(and(eq(email.emailId, sourceEmailId), baseAccess))
			.get();
		if (!source) throw new BizError(t('mailNotFound'), 404);
		const threadId = await this.ensureThreadForEmail(c, source);
		const baseThread = and(baseAccess, eq(email.threadId, threadId));

		let size = Number(params.size);
		if (!Number.isFinite(size) || size <= 0) size = DEFAULT_PAGE_SIZE;
		size = Math.min(Math.floor(size), MAX_PAGE_SIZE);

		const beforeId = Number(params.beforeId);
		const beforeTime = typeof params.beforeTime === 'string' ? params.beforeTime.trim() : '';
		const cursor = beforeTime && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(beforeTime)
			&& Number.isSafeInteger(beforeId) && beforeId > 0
			? or(
				lt(email.createTime, beforeTime),
				and(eq(email.createTime, beforeTime), lt(email.emailId, beforeId))
			)
			: undefined;
		const starJoin = and(eq(star.emailId, email.emailId), eq(star.userId, numericUserId));
		const rows = await db.select({
			emailId: email.emailId,
			threadId: email.threadId,
			folderId: email.folderId,
			type: email.type,
			sendEmail: email.sendEmail,
			name: email.name,
			senderEmail: email.senderEmail,
			subject: email.subject,
			summary: email.summary,
			code: email.code,
			recipient: email.recipient,
			cc: email.cc,
			toEmail: email.toEmail,
			toName: email.toName,
			unread: email.unread,
			createTime: email.createTime,
			autoReply: email.autoReply,
			message: email.message,
			status: email.status,
			isDel: email.isDel,
			starId: star.starId
		}).from(email)
			.innerJoin(account, eq(account.accountId, email.accountId))
			.leftJoin(star, starJoin)
			.where(and(baseThread, cursor))
			.orderBy(desc(email.createTime), desc(email.emailId))
			.limit(size + 1)
			.all();
		const totalRow = await db.select({ total: count() }).from(email)
			.innerJoin(account, eq(account.accountId, email.accountId))
			.where(baseThread)
			.get();
		const hasMore = rows.length > size;
		const page = rows.slice(0, size).reverse().map(item => ({
			...item,
			isStar: item.starId != null ? 1 : 0,
			starId: undefined
		}));
		await trackingService.attachListSummary(c, page);
		const oldest = page[0];
		return {
			threadId,
			messages: page,
			total: Number(totalRow?.total) || page.length,
			hasMore,
			nextCursor: hasMore && oldest
				? { beforeTime: oldest.createTime, beforeId: oldest.emailId }
				: null
		};
	}
};

export default threadService;
