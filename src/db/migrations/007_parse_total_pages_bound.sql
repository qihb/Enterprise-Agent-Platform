ALTER TABLE eap.document_parse_jobs DROP CONSTRAINT document_parse_jobs_total_pages_check;
ALTER TABLE eap.document_parse_jobs ADD CONSTRAINT document_parse_jobs_total_pages_check CHECK (total_pages BETWEEN 0 AND 100000);
