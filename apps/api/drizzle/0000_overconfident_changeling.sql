CREATE TYPE "public"."backup_run_kind" AS ENUM('backup', 'verify', 'drill');--> statement-breakpoint
CREATE TYPE "public"."backup_run_status" AS ENUM('succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."ai_call_outcome" AS ENUM('started', 'succeeded', 'malformed', 'failed', 'possibly_billed', 'cached');--> statement-breakpoint
CREATE TYPE "public"."locality" AS ENUM('local', 'external');--> statement-breakpoint
CREATE TYPE "public"."model_config_status" AS ENUM('active', 'retired');--> statement-breakpoint
CREATE TYPE "public"."provider_kind" AS ENUM('anthropic', 'openai', 'google', 'openrouter', 'ollama', 'openai_compatible');--> statement-breakpoint
CREATE TYPE "public"."structured_output_mode" AS ENUM('native_schema', 'tool_call', 'prompted');--> statement-breakpoint
CREATE TYPE "public"."job_step_status" AS ENUM('pending', 'running', 'done', 'failed', 'awaiting_user', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."workflow_run_status" AS ENUM('queued', 'running', 'awaiting_user', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "backup_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "backup_run_kind" NOT NULL,
	"status" "backup_run_status" NOT NULL,
	"stage" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL,
	"details" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_call" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_step_id" uuid,
	"task_name" text NOT NULL,
	"model_config_revision_id" uuid NOT NULL,
	"budget_id" uuid,
	"attempt" integer NOT NULL,
	"outcome" "ai_call_outcome" NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint,
	"latency_ms" integer,
	"error" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ai_call_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"task_name" text NOT NULL,
	"model_config_revision_id" uuid NOT NULL,
	"output" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_budget" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model_config_id" uuid NOT NULL,
	"period" text NOT NULL,
	"limit_micros" bigint NOT NULL,
	"spent_micros" bigint DEFAULT 0 NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "model_budget_config_period_key" UNIQUE("model_config_id","period"),
	CONSTRAINT "model_budget_non_negative" CHECK ("model_budget"."spent_micros" >= 0 AND "model_budget"."reserved_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "model_config" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid NOT NULL,
	"label" text NOT NULL,
	"current_revision_id" uuid,
	"status" "model_config_status" DEFAULT 'active' NOT NULL,
	CONSTRAINT "model_config_label_unique" UNIQUE("label")
);
--> statement-breakpoint
CREATE TABLE "model_config_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model_config_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"structured_output_mode" "structured_output_mode" NOT NULL,
	"supports_system_prompt" boolean NOT NULL,
	"context_tokens" integer NOT NULL,
	"max_output_tokens" integer NOT NULL,
	"timeout_ms" integer NOT NULL,
	"max_concurrency" integer NOT NULL,
	"input_price_micros_per_mtok" bigint NOT NULL,
	"output_price_micros_per_mtok" bigint NOT NULL,
	"max_cost_per_call_micros" bigint NOT NULL,
	"monthly_budget_micros" bigint,
	"malformed_retries" integer DEFAULT 2 NOT NULL,
	"settings" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_provider" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" "provider_kind" NOT NULL,
	"base_url" text,
	"api_key_env" text,
	"locality" "locality" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_provider_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "prompt_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_name" text NOT NULL,
	"version" integer NOT NULL,
	"schema_version" integer NOT NULL,
	"template" text NOT NULL,
	"template_sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_version_task_version_key" UNIQUE("task_name","version")
);
--> statement-breakpoint
CREATE TABLE "task_model" (
	"task_name" text PRIMARY KEY NOT NULL,
	"model_config_id" uuid NOT NULL,
	"fallback_model_config_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_step" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workflow_run_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"name" text NOT NULL,
	"status" "job_step_status" NOT NULL,
	"input_hash" text,
	"output" jsonb,
	"boss_job_id" text,
	"approved_external_model_config_id" uuid,
	"error" jsonb,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "job_step_run_idx_key" UNIQUE("workflow_run_id","idx")
);
--> statement-breakpoint
CREATE TABLE "workflow_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid,
	"status" "workflow_run_status" NOT NULL,
	"awaiting" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_call" ADD CONSTRAINT "ai_call_model_config_revision_id_model_config_revision_id_fk" FOREIGN KEY ("model_config_revision_id") REFERENCES "public"."model_config_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_budget" ADD CONSTRAINT "model_budget_model_config_id_model_config_id_fk" FOREIGN KEY ("model_config_id") REFERENCES "public"."model_config"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_config" ADD CONSTRAINT "model_config_provider_id_model_provider_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."model_provider"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_config_revision" ADD CONSTRAINT "model_config_revision_model_config_id_model_config_id_fk" FOREIGN KEY ("model_config_id") REFERENCES "public"."model_config"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_model" ADD CONSTRAINT "task_model_model_config_id_model_config_id_fk" FOREIGN KEY ("model_config_id") REFERENCES "public"."model_config"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_step" ADD CONSTRAINT "job_step_workflow_run_id_workflow_run_id_fk" FOREIGN KEY ("workflow_run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;