import { scanTags, renderTags } from './html-tags.js';

const TOKEN_PATTERN = /^[0-9a-f]{32,64}$/;
const LINK_ID_PATTERN = /^[0-9a-f]{16,40}$/;
const PIXEL_HEX = '47494638396101000100800000ffffff00000021f90401000001002c00000000010001000002024401003b';

export const TRACKING_PIXEL_GIF = Uint8Array.from(
	PIXEL_HEX.match(/../g).map(byte => parseInt(byte, 16))
);

function randomHex(byteLength) {
	const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
	return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function createTrackingToken() {
	return randomHex(18);
}

export function createTrackingLinkId() {
	return randomHex(12);
}

export function isTrackingToken(value) {
	return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

export function isTrackingLinkId(value) {
	return typeof value === 'string' && LINK_ID_PATTERN.test(value);
}

export function normalizeTrackingBaseUrl(input) {
	const raw = String(input ?? '').trim();
	if (!raw) return '';
	try {
		const url = new URL(raw);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
		return url.origin;
	} catch {
		return '';
	}
}

// 只改写邮件 HTML 中的 http(s) 链接并追加追踪像素；原文始终保留给发件人查看。
export function createTrackingDraft(html, baseUrl, { createLinkId = createTrackingLinkId } = {}) {
	if (typeof html !== 'string' || !html) return null;
	const base = normalizeTrackingBaseUrl(baseUrl);
	if (!base) return null;

	const token = createTrackingToken();
	const anchors = scanTags(html, (name, _, closing) => !closing && name === 'a');
	const rewriteTags = [];
	const links = [];
	const linkIdsByUrl = new Map();
	const baseOrigin = new URL(base).origin;

	for (const tag of anchors) {
		const href = tag.attrs.get('href')?.trim();
		if (!href) continue;

		let url;
		try {
			url = new URL(href);
		} catch {
			continue;
		}
		if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
		if (url.origin === baseOrigin && url.pathname.startsWith('/api/track/')) continue;

		const originalUrl = url.href;
		let linkId = linkIdsByUrl.get(originalUrl);
		if (!linkId) {
			linkId = createLinkId();
			linkIdsByUrl.set(originalUrl, linkId);
			links.push({ linkId, originalUrl });
		}
		tag.attrs.set('href', `${base}/api/track/click/${token}/${linkId}`);
		rewriteTags.push(tag);
	}

	let trackedHtml = renderTags(html, rewriteTags);
	const pixel = `<img src="${base}/api/track/open/${token}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`;
	const bodyEnd = trackedHtml.toLowerCase().lastIndexOf('</body>');
	if (bodyEnd >= 0) {
		trackedHtml = `${trackedHtml.slice(0, bodyEnd)}${pixel}${trackedHtml.slice(bodyEnd)}`;
	} else {
		trackedHtml += pixel;
	}

	return { token, links, trackedHtml };
}
