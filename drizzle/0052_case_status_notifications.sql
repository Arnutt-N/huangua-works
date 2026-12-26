CREATE TABLE "case_status_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"case_id" text NOT NULL,
	"status" "case_status" NOT NULL,
	"delivery_status" text DEFAULT 'pending' NOT NULL,
	"retry_key" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"lease_owner" text,
	"claimed_until" timestamp,
	"next_attempt_at" timestamp,
	CONSTRAINT "case_status_notifications_retry_key_uid" UNIQUE("retry_key")
);
--> statement-breakpoint
ALTER TABLE "case_status_notifications" ADD CONSTRAINT "case_status_notifications_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_status_notifications_due_idx" ON "case_status_notifications" USING btree ("delivery_status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "case_status_notifications_case_idx" ON "case_status_notifications" USING btree ("case_id");