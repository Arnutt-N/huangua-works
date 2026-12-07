ALTER TABLE "line_webhook_events" DROP CONSTRAINT "line_webhook_events_reply_state_check";--> statement-breakpoint
ALTER TABLE "chat_broadcast_batches" ADD COLUMN "first_attempt_at" timestamp;--> statement-breakpoint
ALTER TABLE "chat_broadcast_batches" ADD COLUMN "resolved_fingerprint" jsonb;--> statement-breakpoint
ALTER TABLE "line_webhook_events" ADD CONSTRAINT "line_webhook_events_reply_state_check" CHECK ("line_webhook_events"."reply_state" IN ('pending', 'none', 'expired', 'auth_failed', 'ambiguous'));