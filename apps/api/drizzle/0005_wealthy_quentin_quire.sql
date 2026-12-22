CREATE TYPE "public"."assessment_source" AS ENUM('analysis', 'answer');--> statement-breakpoint
CREATE TYPE "public"."gap_answer" AS ENUM('met', 'partial', 'not_met');--> statement-breakpoint
CREATE TABLE "application" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_posting_revision_id" uuid NOT NULL,
	"analysis" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gap_question" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"question" text NOT NULL,
	"answer" "gap_answer",
	"fact_id" uuid,
	"answered_at" timestamp with time zone,
	CONSTRAINT "gap_question_item_key" UNIQUE("application_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "job_posting" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_posting_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_posting_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"raw" text NOT NULL,
	"text" text NOT NULL,
	"flags" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_posting_revision_number_key" UNIQUE("job_posting_id","number")
);
--> statement-breakpoint
CREATE TABLE "scoring_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer NOT NULL,
	"weights" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scoring_version_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "strength_assessment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"source" "assessment_source" NOT NULL,
	"from_model" jsonb NOT NULL,
	"items" jsonb NOT NULL,
	"score" jsonb NOT NULL,
	"scoring_version_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "strength_assessment_number_key" UNIQUE("application_id","number")
);
--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_job_posting_revision_id_job_posting_revision_id_fk" FOREIGN KEY ("job_posting_revision_id") REFERENCES "public"."job_posting_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gap_question" ADD CONSTRAINT "gap_question_application_id_application_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gap_question" ADD CONSTRAINT "gap_question_fact_id_fact_id_fk" FOREIGN KEY ("fact_id") REFERENCES "public"."fact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_posting_revision" ADD CONSTRAINT "job_posting_revision_job_posting_id_job_posting_id_fk" FOREIGN KEY ("job_posting_id") REFERENCES "public"."job_posting"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strength_assessment" ADD CONSTRAINT "strength_assessment_application_id_application_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strength_assessment" ADD CONSTRAINT "strength_assessment_scoring_version_id_scoring_version_id_fk" FOREIGN KEY ("scoring_version_id") REFERENCES "public"."scoring_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gap_question_fact_idx" ON "gap_question" USING btree ("fact_id");