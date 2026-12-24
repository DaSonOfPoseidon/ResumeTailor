CREATE TYPE "public"."suggestion_status" AS ENUM('open', 'accepted', 'discarded');--> statement-breakpoint
CREATE TABLE "document_draft" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"job_posting_revision_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"document" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_draft_application_id_unique" UNIQUE("application_id")
);
--> statement-breakpoint
CREATE TABLE "draft_suggestion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"draft_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"unit_revision" integer NOT NULL,
	"text" text NOT NULL,
	"fact_revision_ids" jsonb NOT NULL,
	"status" "suggestion_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "unit_validation" (
	"draft_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"unit_revision" integer NOT NULL,
	"code_results" jsonb NOT NULL,
	"verifier_claims" jsonb,
	"clearing_evidence" jsonb,
	"validator_versions" jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	CONSTRAINT "unit_validation_draft_id_unit_id_unit_revision_pk" PRIMARY KEY("draft_id","unit_id","unit_revision")
);
--> statement-breakpoint
ALTER TABLE "document_draft" ADD CONSTRAINT "document_draft_application_id_application_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_draft" ADD CONSTRAINT "document_draft_posting_revision_fk" FOREIGN KEY ("job_posting_revision_id") REFERENCES "public"."job_posting_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_suggestion" ADD CONSTRAINT "draft_suggestion_draft_id_document_draft_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."document_draft"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_validation" ADD CONSTRAINT "unit_validation_draft_id_document_draft_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."document_draft"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "draft_suggestion_draft_idx" ON "draft_suggestion" USING btree ("draft_id");