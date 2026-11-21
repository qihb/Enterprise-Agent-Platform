CREATE TABLE eap.document_parse_jobs (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL UNIQUE REFERENCES eap.documents(id) ON DELETE RESTRICT,
  parser_version text NOT NULL CHECK (length(parser_version) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','succeeded','partial','no_text','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 1000),
  execution_token uuid,
  lease_until timestamptz,
  page_count integer NOT NULL DEFAULT 0 CHECK (page_count BETWEEN 0 AND 200),
  error_code text CHECK (error_code IN ('invalid_pdf','password_required','limit_exceeded','timeout','worker_failed','storage_failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (id, document_id),
  CHECK ((status = 'running' AND execution_token IS NOT NULL AND lease_until IS NOT NULL)
    OR (status <> 'running' AND execution_token IS NULL AND lease_until IS NULL)),
  CHECK ((status IN ('succeeded','partial','no_text') AND page_count > 0)
    OR (status NOT IN ('succeeded','partial','no_text') AND page_count = 0)),
  CHECK ((status = 'failed' AND error_code IS NOT NULL) OR (status <> 'failed' AND error_code IS NULL)),
  CHECK (updated_at >= created_at)
);
CREATE INDEX parse_jobs_queue ON eap.document_parse_jobs (created_at, id) WHERE status = 'queued';
CREATE INDEX parse_jobs_expired ON eap.document_parse_jobs (lease_until, id) WHERE status = 'running';

CREATE TABLE eap.document_pages (
  document_id uuid NOT NULL,
  job_id uuid NOT NULL,
  page_number integer NOT NULL CHECK (page_number BETWEEN 1 AND 200),
  text_ciphertext bytea NOT NULL CHECK (octet_length(text_ciphertext) BETWEEN 28 AND 5242908),
  text_length integer NOT NULL CHECK (text_length BETWEEN 0 AND 5242880),
  extraction_status text NOT NULL CHECK (extraction_status IN ('text','no_text')),
  PRIMARY KEY (document_id, page_number),
  FOREIGN KEY (job_id, document_id) REFERENCES eap.document_parse_jobs(id, document_id) ON DELETE RESTRICT,
  CHECK ((extraction_status = 'text' AND text_length > 0)
    OR (extraction_status = 'no_text' AND text_length = 0))
);
REVOKE ALL ON eap.document_parse_jobs, eap.document_pages FROM PUBLIC;
GRANT SELECT, INSERT ON eap.document_parse_jobs TO eap_v1_app;
GRANT UPDATE (status, attempts, execution_token, lease_until, page_count, error_code,
  updated_at, completed_at) ON eap.document_parse_jobs TO eap_v1_app;
GRANT SELECT, INSERT, DELETE ON eap.document_pages TO eap_v1_app;
