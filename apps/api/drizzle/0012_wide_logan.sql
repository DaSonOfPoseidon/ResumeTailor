CREATE TABLE "document_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"draft_revision" integer NOT NULL,
	"basis_sha256" text NOT NULL,
	"document" jsonb NOT NULL,
	"evidence" jsonb NOT NULL,
	"job_posting_revision_id" uuid NOT NULL,
	"posting_text_sha256" text NOT NULL,
	"analysis" jsonb,
	"score" jsonb,
	"scoring_version_id" uuid,
	"template_version_id" uuid NOT NULL,
	"renderer_version" text NOT NULL,
	"validation" jsonb NOT NULL,
	"models" jsonb NOT NULL,
	"file_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_version_file_id_unique" UNIQUE("file_id"),
	CONSTRAINT "document_version_basis_key" UNIQUE("draft_id","draft_revision","basis_sha256"),
	CONSTRAINT "document_version_number_key" UNIQUE("application_id","number")
);
--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_application_id_application_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_draft_id_document_draft_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."document_draft"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_scoring_version_id_scoring_version_id_fk" FOREIGN KEY ("scoring_version_id") REFERENCES "public"."scoring_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_template_version_id_template_version_id_fk" FOREIGN KEY ("template_version_id") REFERENCES "public"."template_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_file_id_stored_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."stored_file"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_posting_revision_fk" FOREIGN KEY ("job_posting_revision_id") REFERENCES "public"."job_posting_revision"("id") ON DELETE no action ON UPDATE no action;