CREATE TABLE "kept_lines" (
	"first_fact_id" uuid NOT NULL,
	"second_fact_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kept_lines_first_fact_id_second_fact_id_pk" PRIMARY KEY("first_fact_id","second_fact_id")
);
--> statement-breakpoint
CREATE TABLE "line_comparison" (
	"first_revision_id" uuid NOT NULL,
	"second_revision_id" uuid NOT NULL,
	"same" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "line_comparison_first_revision_id_second_revision_id_pk" PRIMARY KEY("first_revision_id","second_revision_id")
);
--> statement-breakpoint
ALTER TABLE "kept_lines" ADD CONSTRAINT "kept_lines_first_fact_id_fact_id_fk" FOREIGN KEY ("first_fact_id") REFERENCES "public"."fact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kept_lines" ADD CONSTRAINT "kept_lines_second_fact_id_fact_id_fk" FOREIGN KEY ("second_fact_id") REFERENCES "public"."fact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_comparison" ADD CONSTRAINT "line_comparison_first_revision_id_fact_revision_id_fk" FOREIGN KEY ("first_revision_id") REFERENCES "public"."fact_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_comparison" ADD CONSTRAINT "line_comparison_second_revision_id_fact_revision_id_fk" FOREIGN KEY ("second_revision_id") REFERENCES "public"."fact_revision"("id") ON DELETE no action ON UPDATE no action;