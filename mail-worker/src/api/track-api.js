import app from '../hono/hono';
import trackingService from '../service/tracking-service';
import {
	TRACKING_PIXEL_GIF,
	isTrackingLinkId,
	isTrackingToken,
	normalizeTrackingTargetUrl
} from '../utils/tracking-utils';

const noIndex = 'noindex, nofollow, noarchive';

app.get('/track/open/:file', async (c) => {
	const file = c.req.param('file') || '';
	const token = file.toLowerCase().endsWith('.gif') ? file.slice(0, -4) : '';
	if (token) {
		try {
			await trackingService.recordOpen(c, token);
		} catch (error) {
			console.error('处理邮件打开追踪失败:', error.message || 'unknown error');
		}
	}

	return new Response(TRACKING_PIXEL_GIF, {
		status: 200,
		headers: {
			'Content-Type': 'image/gif',
			'Content-Length': String(TRACKING_PIXEL_GIF.length),
			'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
			Pragma: 'no-cache',
			Expires: '0',
			'X-Robots-Tag': noIndex
		}
	});
});

app.get('/track/click/:token/:linkId', async (c) => {
	const { token, linkId } = c.req.param();
	let target = null;
	try {
		target = await trackingService.recordClick(c, token, linkId);
	} catch (error) {
		console.error('处理邮件点击追踪失败:', error.message || 'unknown error');
	}
	// 邮件或其追踪记录被彻底删除后，数据库已无映射；此时直接从原链接参数跳转且不再记录事件。
	if (!target && isTrackingToken(token) && isTrackingLinkId(linkId)) {
		target = normalizeTrackingTargetUrl(c.req.query('url')) || null;
	}

	if (!target) {
		return new Response('Not Found', {
			status: 404,
			headers: {
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': 'no-store',
				'X-Robots-Tag': noIndex
			}
		});
	}

	return new Response(null, {
		status: 302,
		headers: {
			Location: target,
			'Cache-Control': 'no-store',
			'Referrer-Policy': 'no-referrer',
			'X-Robots-Tag': noIndex
		}
	});
});
