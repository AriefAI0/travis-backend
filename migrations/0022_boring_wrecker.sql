ALTER TABLE "pipeline_event" ADD COLUMN "start_time" time(0);--> statement-breakpoint
UPDATE "pipeline_event" SET "start_time" = ("event_at" AT TIME ZONE 'UTC')::time(0) WHERE "event_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "pipeline_event" ADD COLUMN "video_timestamp_sec" integer;--> statement-breakpoint
ALTER TABLE "pipeline_event" ADD COLUMN "remarks" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pipeline_event" ADD CONSTRAINT "pipeline_event_video_timestamp_nonnegative" CHECK ("pipeline_event"."video_timestamp_sec" >= 0);