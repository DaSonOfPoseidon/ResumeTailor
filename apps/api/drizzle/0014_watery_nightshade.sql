CREATE TYPE "public"."fact_gap" AS ENUM('parts', 'results', 'skills', 'employer', 'title', 'dates', 'link', 'institution', 'credential', 'issuer', 'issued');--> statement-breakpoint
CREATE TABLE "fact_gap_dismissal" (
	"fact_id" uuid NOT NULL,
	"gap" "fact_gap" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fact_gap_dismissal_fact_id_gap_pk" PRIMARY KEY("fact_id","gap")
);
--> statement-breakpoint
CREATE TABLE "fact_suggestion" (
	"revision_id" uuid PRIMARY KEY NOT NULL,
	"details" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fact_gap_dismissal" ADD CONSTRAINT "fact_gap_dismissal_fact_id_fact_id_fk" FOREIGN KEY ("fact_id") REFERENCES "public"."fact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_suggestion" ADD CONSTRAINT "fact_suggestion_revision_id_fact_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."fact_revision"("id") ON DELETE no action ON UPDATE no action;