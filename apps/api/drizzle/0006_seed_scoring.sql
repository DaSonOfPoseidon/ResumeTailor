INSERT INTO "scoring_version" ("number", "weights") VALUES
	(1, '{"required": 3, "preferred": 1, "partial": 0.5, "threshold": 50, "formula": "fit*completeness"}');
--> statement-breakpoint
INSERT INTO "skill" ("canonical", "synonyms") VALUES
	('JavaScript', ARRAY['JS', 'ECMAScript']),
	('TypeScript', ARRAY['TS']),
	('Node.js', ARRAY['Node', 'NodeJS']),
	('React', ARRAY['React.js', 'ReactJS']),
	('Vue', ARRAY['Vue.js', 'VueJS']),
	('Go', ARRAY['Golang']),
	('C#', ARRAY['C Sharp', 'CSharp']),
	('PostgreSQL', ARRAY['Postgres']),
	('Kubernetes', ARRAY['K8s']),
	('Amazon Web Services', ARRAY['AWS']),
	('Google Cloud Platform', ARRAY['GCP', 'Google Cloud']),
	('Microsoft Azure', ARRAY['Azure']),
	('CI/CD', ARRAY['Continuous integration', 'CICD']),
	('Machine learning', ARRAY['ML']),
	('Microsoft Excel', ARRAY['Excel'])
ON CONFLICT DO NOTHING;
