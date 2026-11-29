CREATE TYPE "public"."video_clip_source" AS ENUM('live', 'uploaded');--> statement-breakpoint
CREATE TYPE "public"."video_clip_upload_status" AS ENUM('pending', 'ready', 'failed');--> statement-breakpoint
ALTER TABLE "video_clip" ALTER COLUMN "session_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "result_image" ADD COLUMN "last_updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "source_kind" "video_clip_source" DEFAULT 'live' NOT NULL;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "storage_stem" text;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "content_type" text;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "file_size_bytes" bigint;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "upload_status" "video_clip_upload_status" DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "multipart_upload_id" text;--> statement-breakpoint
CREATE INDEX "idx_result_image_pending_cleanup" ON "result_image" USING btree ("status","last_updated_at") WHERE "result_image"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_video_clip_pending_cleanup" ON "video_clip" USING btree ("upload_status","last_updated_at") WHERE "video_clip"."upload_status" = 'pending';--> statement-breakpoint
ALTER TABLE "video_clip" ADD CONSTRAINT "video_clip_session_check" CHECK (("video_clip"."source_kind" = 'live' AND "video_clip"."session_id" IS NOT NULL)
       OR ("video_clip"."source_kind" = 'uploaded' AND "video_clip"."session_id" IS NULL));