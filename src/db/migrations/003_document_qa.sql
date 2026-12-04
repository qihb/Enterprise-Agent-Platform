-- 资料问答（检索增强）分块表。
-- 依赖 pg_trgm 与 pgvector；pgvector 非 trusted，需由超级用户预先安装，此处的 IF NOT EXISTS 仅作声明与幂等。
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE eap.document_chunks (
  document_id uuid NOT NULL,
  job_id uuid NOT NULL,
  page_no integer NOT NULL CHECK (page_no BETWEEN 1 AND 200),
  chunk_index integer NOT NULL CHECK (chunk_index BETWEEN 0 AND 4095),
  text_cipher bytea NOT NULL CHECK (octet_length(text_cipher) BETWEEN 28 AND 1048604),
  search_text text NOT NULL CHECK (length(search_text) BETWEEN 1 AND 1048576),
  char_count integer NOT NULL CHECK (char_count BETWEEN 1 AND 1048576),
  embedding vector(512),
  embedding_model text CHECK (embedding_model IS NULL OR length(embedding_model) BETWEEN 1 AND 100),
  embedding_version text CHECK (embedding_version IS NULL OR length(embedding_version) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, chunk_index),
  FOREIGN KEY (job_id, document_id) REFERENCES eap.document_parse_jobs(id, document_id) ON DELETE RESTRICT,
  CHECK ((embedding IS NULL) = (embedding_model IS NULL)),
  CHECK ((embedding IS NULL) = (embedding_version IS NULL))
);

CREATE INDEX document_chunks_page ON eap.document_chunks (document_id, page_no);
CREATE INDEX document_chunks_search ON eap.document_chunks USING gin (search_text gin_trgm_ops);
CREATE INDEX document_chunks_embedding ON eap.document_chunks USING hnsw (embedding vector_cosine_ops);

REVOKE ALL ON eap.document_chunks FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON eap.document_chunks TO eap_v1_app;
