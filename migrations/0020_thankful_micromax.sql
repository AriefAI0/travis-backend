ALTER TABLE "result" ALTER COLUMN "display_number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "result" ADD COLUMN "is_draft" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "original_file_name" text;--> statement-breakpoint
ALTER TABLE "video_clip" ADD COLUMN "browser_playable" boolean;