import http from '@/axios/index.js';

export function emailTracking(emailId) {
    return http.get('/email/tracking', {params: {emailId}})
}
