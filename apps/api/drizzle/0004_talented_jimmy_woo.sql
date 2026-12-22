CREATE TYPE "public"."container_kind" AS ENUM('job', 'project', 'school');--> statement-breakpoint
CREATE TYPE "public"."fact_decision" AS ENUM('approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."fact_kind" AS ENUM('employment', 'accomplishment', 'skill_claim', 'education', 'certification', 'eligibility');--> statement-breakpoint
CREATE TYPE "public"."fact_status" AS ENUM('active', 'retired');--> statement-breakpoint
CREATE TYPE "public"."stored_file_kind" AS ENUM('import_source', 'version_pdf');--> statement-breakpoint
CREATE TABLE "container" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "container_kind" NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "fact_kind" NOT NULL,
	"container_id" uuid,
	"status" "fact_status" DEFAULT 'active' NOT NULL,
	"current_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fact_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fact_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"source" jsonb NOT NULL,
	"previous_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fact_revision_fact_id_key" UNIQUE("fact_id","id"),
	CONSTRAINT "fact_revision_number_key" UNIQUE("fact_id","number")
);
--> statement-breakpoint
CREATE TABLE "fact_revision_decision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision_id" uuid NOT NULL,
	"decision" "fact_decision" NOT NULL,
	"note" text,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fact_revision_decision_revision_id_unique" UNIQUE("revision_id")
);
--> statement-breakpoint
CREATE TABLE "profile" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"contact" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_single_row" CHECK ("profile"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "skill" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical" text NOT NULL,
	"synonyms" text[] DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stored_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "stored_file_kind" NOT NULL,
	"mime" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"page_count" integer,
	"extraction" jsonb,
	"version_owned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stored_file_size_check" CHECK ("stored_file"."size" = octet_length("stored_file"."bytes"))
);
--> statement-breakpoint
ALTER TABLE "fact" ADD CONSTRAINT "fact_container_id_container_id_fk" FOREIGN KEY ("container_id") REFERENCES "public"."container"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact" ADD CONSTRAINT "fact_current_revision_fk" FOREIGN KEY ("id","current_revision_id") REFERENCES "public"."fact_revision"("fact_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_revision" ADD CONSTRAINT "fact_revision_fact_id_fact_id_fk" FOREIGN KEY ("fact_id") REFERENCES "public"."fact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_revision" ADD CONSTRAINT "fact_revision_previous_revision_id_fact_revision_id_fk" FOREIGN KEY ("previous_revision_id") REFERENCES "public"."fact_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_revision_decision" ADD CONSTRAINT "fact_revision_decision_revision_id_fact_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."fact_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fact_container_idx" ON "fact" USING btree ("container_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_canonical_key" ON "skill" USING btree (lower("canonical"));