ALTER TABLE eap.document_parse_jobs
  ADD COLUMN total_pages integer NOT NULL DEFAULT 0 CHECK (total_pages BETWEEN 0 AND 200),
  ADD COLUMN progress_pages integer NOT NULL DEFAULT 0 CHECK (progress_pages BETWEEN 0 AND 200),
  ADD CONSTRAINT parse_jobs_progress_order CHECK (progress_pages <= total_pages);
GRANT UPDATE (total_pages, progress_pages) ON eap.document_parse_jobs TO eap_v1_app;
