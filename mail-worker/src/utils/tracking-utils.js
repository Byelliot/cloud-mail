import { scanTags, renderTags } from './html-tags.js';
import { decodeHTML, escapeAttribute } from 'entities';

const TOKEN_PATTERN = /^[0-9a-f]{32,64}$/;
const LINK_ID_PATTERN = /^[0-9a-f]{16,40}$/;
const BARE_URL_PATTERN = /https?:\/\/[^\s<>"'，。；：！？、）】》]+/gi;
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title']);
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

export function normalizeTrackingTargetUrl(input) {
	const raw = String(input ?? '').trim();
	if (!raw || raw.length > 8192 || /[\r\n]/.test(raw)) return '';
	try {
		const url = new URL(raw);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
		return url.href;
	} catch {
		return '';
	}
}

function decodeText(value) {
	return decodeHTML(String(value ?? ''))
		.replace(/<[^>]*>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function anchorText(html, tag) {
	const close = /<\/a\s*>/i.exec(html.slice(tag.end));
	if (!close) return '';
	return decodeText(html.slice(tag.end, tag.end + close.index)).slice(0, 200);
}

function trimBareUrl(match) {
	let value = match;
	let suffix = '';
	const nbspIndex = value.toLowerCase().indexOf('&nbsp;');
	if (nbspIndex >= 0) {
		suffix = value.slice(nbspIndex);
		value = value.slice(0, nbspIndex);
	}
	let end = value.length;
	while (end > 0) {
		const char = value[end - 1];
		if ('.,;:!?'.includes(char) || '，。；：！？、）】》'.includes(char)) {
			end -= 1;
			continue;
		}
		if (char === ')' || char === ']' || char === '}') {
			const open = char === ')' ? '(' : char === ']' ? '[' : '{';
			const opens = value.split(open).length - 1;
			const closes = value.split(char).length - 1;
			if (closes > opens) {
				end -= 1;
				continue;
			}
		}
		break;
	}
	return { urlText: value.slice(0, end), suffix: value.slice(end) + suffix };
}

function findTagEnd(html, start) {
	let quote = '';
	for (let index = start + 1; index < html.length; index += 1) {
		const char = html[index];
		if (quote) {
			if (char === quote) quote = '';
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (char === '>') return index + 1;
	}
	return html.length;
}

function linkifyText(text, createLink) {
	return text.replace(BARE_URL_PATTERN, (match) => {
		const { urlText, suffix } = trimBareUrl(match);
		if (!urlText) return match;
		const decodedUrl = decodeText(urlText);
		const trackingUrl = createLink(decodedUrl, decodedUrl);
		if (!trackingUrl) return match;
		return `<a href="${escapeAttribute(trackingUrl)}">${urlText}</a>${suffix}`;
	});
}

// 在已有 <a> 之外把裸 URL 转为追踪链接，同时跳过标签属性、注释和 script/style 等原始文本。
function linkifyBareUrls(html, createLink) {
	let result = '';
	let position = 0;
	let anchorDepth = 0;
	while (position < html.length) {
		const nextTag = html.indexOf('<', position);
		if (nextTag < 0) {
			const text = html.slice(position);
			result += anchorDepth === 0 ? linkifyText(text, createLink) : text;
			break;
		}
		if (nextTag > position) {
			const text = html.slice(position, nextTag);
			result += anchorDepth === 0 ? linkifyText(text, createLink) : text;
		}
		if (html.startsWith('<!--', nextTag)) {
			const close = html.indexOf('-->', nextTag + 4);
			const end = close < 0 ? html.length : close + 3;
			result += html.slice(nextTag, end);
			position = end;
			continue;
		}
		const end = findTagEnd(html, nextTag);
		const rawTag = html.slice(nextTag, end);
		const match = /^<\s*(\/?)\s*([a-zA-Z][\w:-]*)/.exec(rawTag);
		if (!match) {
			result += rawTag;
			position = end;
			continue;
		}
		const closing = Boolean(match[1]);
		const name = match[2].toLowerCase();
		const selfClosing = /\/\s*>$/.test(rawTag);
		if (!closing && name === 'a' && !selfClosing) {
			anchorDepth += 1;
		} else if (closing && name === 'a' && anchorDepth > 0) {
			anchorDepth -= 1;
		}
		result += rawTag;
		position = end;
		if (!closing && !selfClosing && RAW_TEXT_TAGS.has(name)) {
			const rawEnd = new RegExp(`</\\s*${name}\\s*>`, 'ig');
			rawEnd.lastIndex = position;
			const close = rawEnd.exec(html);
			const stop = close ? rawEnd.lastIndex : html.length;
			result += html.slice(position, stop);
			position = stop;
		}
	}
	return result;
}

// 改写 HTML 中超链接和裸 URL，并追加追踪像素；原文始终保留给发件人查看。
export function createTrackingDraft(html, baseUrl, { createLinkId = createTrackingLinkId } = {}) {
	if (typeof html !== 'string' || !html) return null;
	const base = normalizeTrackingBaseUrl(baseUrl);
	if (!base) return null;

	const token = createTrackingToken();
	const anchors = scanTags(html, (name, _, closing) => !closing && name === 'a');
	const rewriteTags = [];
	const links = [];
	const baseOrigin = new URL(base).origin;
	const createTrackedLink = (decodedUrl, text) => {
		let url;
		try {
			url = new URL(decodedUrl);
		} catch {
			return null;
		}
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		if (url.origin === baseOrigin && url.pathname.startsWith('/api/track/')) return null;
		const linkId = createLinkId();
		const originalUrl = url.href;
		links.push({
			linkId,
			originalUrl,
			linkText: String(text || '').trim().slice(0, 200)
		});
		// 原链接同时写入 url 参数：即使邮件追踪记录被彻底删除，收件人仍能跳转。
		return `${base}/api/track/click/${token}/${linkId}?url=${encodeURIComponent(originalUrl)}`;
	};

	for (const tag of anchors) {
		const href = tag.attrs.get('href')?.trim();
		if (!href) continue;
		const trackingUrl = createTrackedLink(decodeHTML(href), anchorText(html, tag));
		if (!trackingUrl) continue;
		tag.attrs.set('href', trackingUrl);
		rewriteTags.push(tag);
	}

	let trackedHtml = renderTags(html, rewriteTags);
	trackedHtml = linkifyBareUrls(trackedHtml, createTrackedLink);
	const pixel = `<img src="${base}/api/track/open/${token}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`;
	const bodyEnd = trackedHtml.toLowerCase().lastIndexOf('</body>');
	if (bodyEnd >= 0) {
		trackedHtml = `${trackedHtml.slice(0, bodyEnd)}${pixel}${trackedHtml.slice(bodyEnd)}`;
	} else {
		trackedHtml += pixel;
	}

	return { token, links, trackedHtml };
}
