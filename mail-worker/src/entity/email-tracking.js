import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const emailTracking = sqliteTable('email_tracking', {
	emailId: integer('email_id').primaryKey(),
	userId: integer('user_id').notNull(),
	token: text('token').notNull().unique(),
	baseUrl: text('base_url').notNull().default(''),
	createTime: text('create_time').default(sql`CURRENT_TIMESTAMP`).notNull()
});

export const emailTrackingLink = sqliteTable('email_tracking_link', {
	linkId: text('link_id').primaryKey(),
	emailId: integer('email_id').notNull(),
	originalUrl: text('original_url').notNull(),
	linkText: text('link_text').default('').notNull(),
	createTime: text('create_time').default(sql`CURRENT_TIMESTAMP`).notNull()
});

export const emailTrackingEvent = sqliteTable('email_tracking_event', {
	eventId: integer('event_id').primaryKey({ autoIncrement: true }),
	emailId: integer('email_id').notNull(),
	linkId: text('link_id'),
	eventType: text('event_type').notNull(),
	ip: text('ip').notNull().default(''),
	userAgent: text('user_agent').notNull().default(''),
	createTime: text('create_time').default(sql`CURRENT_TIMESTAMP`).notNull()
});
