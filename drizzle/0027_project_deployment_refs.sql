ALTER TABLE "deployment_records" ADD COLUMN "deployment_ref" text;--> statement-breakpoint
WITH refs AS (
  SELECT DISTINCT ON (installation_id, repo_id, subject #>> '{status,id}')
    installation_id, repo_id, subject #>> '{status,id}' AS status_id,
    left(subject #>> '{deployment,ref}', 255) AS deployment_ref
  FROM webhook_deliveries
  WHERE event = 'deployment_status' AND status = 'processed'
    AND subject #>> '{status,id}' IS NOT NULL
    AND nullif(subject #>> '{deployment,ref}', '') IS NOT NULL
  ORDER BY installation_id, repo_id, subject #>> '{status,id}', received_at DESC, id DESC
)
UPDATE deployment_records AS deployment
SET deployment_ref = refs.deployment_ref
FROM refs
JOIN github_repositories AS repository ON repository.repo_id = refs.repo_id
JOIN github_installations AS installation ON installation.id = repository.installation_ref
  AND installation.installation_id = refs.installation_id
WHERE deployment.repository_id = repository.id
  AND deployment.external_id = 'deployment_status:' || refs.status_id;
--> statement-breakpoint
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_ref_ck" CHECK (char_length(deployment_ref) BETWEEN 1 AND 255);
