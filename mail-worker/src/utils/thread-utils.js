const MAX_MESSAGE_IDS = 80;

const REPLY_PREFIX = /^\s*(?:(?:re|aw|sv|antw|res|回复|回覆|答复)\s*(?:\[\d+\])?\s*[:：])\s*/iu;
const AUTO_REPLY_PREFIX = /^\s*自动回复\s*[:：]\s*/u;
const FORWARD_PREFIX = /^\s*(?:(?:fwd?|fw|转发|轉發)\s*(?:\[\d+\])?\s*[:：])\s*/iu;

function cleanMessageId(value) {
	let id = String(value ?? '').trim().replace(/^[<"'\s]+|[>"'\s]+$/g, '');
	if (!id || id.length > 500 || /[\s<>]/.test(id)) return '';
	return `<${id}>`;
}

export function canonicalMessageId(value) {
	if (Array.isArray(value)) {
		for (const item of value) {
			const id = canonicalMessageId(item);
			if (id) return id;
		}
		return '';
	}
	const raw = String(value ?? '').trim();
	if (!raw) return '';
	const bracketed = raw.match(/<[^<>]+>/g);
	if (bracketed?.length) {
		for (const token of bracketed) {
			const id = cleanMessageId(token);
			if (id) return id;
		}
		return '';
	}
	for (const token of raw.split(/[\s,]+/)) {
		const id = cleanMessageId(token);
		if (id) return id;
	}
	return '';
}

export function canonicalMessageIds(value) {
	const source = Array.isArray(value) ? value.join(' ') : String(value ?? '');
	if (!source.trim()) return [];
	const bracketed = source.match(/<[^<>]+>/g);
	const tokens = bracketed?.length ? bracketed : source.split(/[\s,]+/);
	const result = [];
	const seen = new Set();
	for (const token of tokens) {
		const id = cleanMessageId(token);
		if (!id || seen.has(id)) continue;
		seen.add(id);
		result.push(id);
		if (result.length >= MAX_MESSAGE_IDS) break;
	}
	return result;
}

// 回复时发送 In-Reply-To 与完整 References，而不是只带上上一封的 Message-ID。
export function buildReplyThreading(parent = {}) {
	const parentId = canonicalMessageId(parent.messageId);
	const references = canonicalMessageIds(parent.relation);
	const parentInReplyTo = canonicalMessageId(parent.inReplyTo);
	const chain = [];
	for (const id of [...references, parentInReplyTo, parentId]) {
		if (id && !chain.includes(id)) chain.push(id);
	}
	if (parentId) {
		const index = chain.indexOf(parentId);
		if (index >= 0 && index !== chain.length - 1) {
			chain.splice(index, 1);
			chain.push(parentId);
		}
	}
	return {
		replyToMessageId: parentId || chain[chain.length - 1] || '',
		references: chain.join(' ')
	};
}

export function createThreadId() {
	return `thread_${crypto.randomUUID()}`;
}

export function createOutboundMessageId(emailAddress) {
	const address = normalizeAddress(emailAddress);
	const domain = address.includes('@') ? address.split('@').pop() : '';
	const safeDomain = /^[a-z0-9.-]+$/.test(domain) ? domain : 'cloudmail.local';
	const token = `${crypto.randomUUID()}.${Date.now().toString(36)}`;
	return `<${token}@${safeDomain}>`;
}

export function normalizeThreadSubject(subject) {
	let value = String(subject ?? '').normalize('NFKC').trim();
	while (value) {
		const next = value.replace(REPLY_PREFIX, '').replace(FORWARD_PREFIX, '').replace(AUTO_REPLY_PREFIX, '').trim();
		if (next === value) break;
		value = next;
	}
	return value.replace(/\s+/g, ' ').toLowerCase();
}

export function isReplySubject(subject) {
	const value = String(subject ?? '');
	return REPLY_PREFIX.test(value) || AUTO_REPLY_PREFIX.test(value);
}

export function isForwardSubject(subject) {
	return FORWARD_PREFIX.test(String(subject ?? ''));
}

export function normalizeAddress(value) {
	const raw = String(value ?? '').trim();
	if (!raw) return '';
	const angle = raw.match(/<([^<>]+)>/);
	const address = (angle ? angle[1] : raw).trim().toLowerCase();
	if (!/^[^\s@]+@[^\s@]+$/.test(address)) return '';
	return address;
}

export const threadUtils = {
	canonicalMessageId,
	canonicalMessageIds,
	buildReplyThreading,
	createThreadId,
	createOutboundMessageId,
	normalizeThreadSubject,
	isReplySubject,
	isForwardSubject,
	normalizeAddress
};

export default threadUtils;
