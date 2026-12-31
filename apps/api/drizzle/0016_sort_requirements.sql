-- Scoring version 2: the weights of version 1, with the fit counted over the requirements of the resume only
INSERT INTO "scoring_version" ("number", "weights") VALUES
	(2, '{"required": 3, "preferred": 1, "partial": 0.5, "threshold": 50, "formula": "resume_fit*completeness"}');
--> statement-breakpoint
-- the sorting reads words of the posting, so it starts on the models that read postings
INSERT INTO "task_model" ("task_name", "model_config_id", "fallback_model_config_ids")
SELECT 'requirement_sorting', "model_config_id", "fallback_model_config_ids"
FROM "task_model" WHERE "task_name" = 'posting_analysis'
ON CONFLICT DO NOTHING;
