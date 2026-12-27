-- 资料格式扩展（DOCX 接入）：把「页」抽象泛化为通用「块 + 定位符」。
-- 目标：PDF 与 DOCX 统一落到 eap.document_blocks（替代 eap.document_pages），
-- 并把 document_chunks.page_no 更名为 block_index；同时放开上传格式白名单。
-- 密文与 AAD 数值口径不变：PDF 的 block_index 与原 page_number 同值，存量密文继续可解密。

-- 1) 通用块表：PDF 块 = 页（locator_type='page'）；DOCX 块 = 标题节（'heading'）或段落（'paragraph'）。
CREATE TABLE eap.document_blocks (
  document_id uuid NOT NULL,
  job_id uuid NOT NULL,
  block_index integer NOT NULL CHECK (block_index BETWEEN 1 AND 5000),
  locator_type text NOT NULL CHECK (locator_type IN ('page','heading','paragraph')),
  locator_label text CHECK (locator_label IS NULL OR length(locator_label) BETWEEN 1 AND 200),
  text_ciphertext bytea NOT NULL CHECK (octet_length(text_ciphertext) BETWEEN 28 AND 5242908),
  text_length integer NOT NULL CHECK (text_length BETWEEN 0 AND 5242880),
  extraction_status text NOT NULL CHECK (extraction_status IN ('text','no_text')),
  PRIMARY KEY (document_id, block_index),
  FOREIGN KEY (job_id, document_id) REFERENCES eap.document_parse_jobs(id, document_id) ON DELETE RESTRICT,
  CHECK ((extraction_status = 'text' AND text_length > 0)
    OR (extraction_status = 'no_text' AND text_length = 0)),
  -- 仅标题块可携带定位标签；页块/段落块的定位文案由应用层按序号生成。
  CHECK ((locator_type = 'heading') = (locator_label IS NOT NULL))
);

-- 2) 存量 PDF 拷贝为「页块」，随后删除旧表（破坏性步骤）。
INSERT INTO eap.document_blocks
  (document_id, job_id, block_index, locator_type, locator_label, text_ciphertext, text_length, extraction_status)
SELECT document_id, job_id, page_number, 'page', NULL, text_ciphertext, text_length, extraction_status
FROM eap.document_pages;
DROP TABLE eap.document_pages;

REVOKE ALL ON eap.document_blocks FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON eap.document_blocks TO eap_v1_app;

-- 3) 分块表：page_no 更名为 block_index（PDF 数值不变），上限 200 → 5000，索引同步改名。
ALTER TABLE eap.document_chunks RENAME COLUMN page_no TO block_index;
ALTER TABLE eap.document_chunks DROP CONSTRAINT document_chunks_page_no_check;
ALTER TABLE eap.document_chunks ADD CONSTRAINT document_chunks_block_index_check
  CHECK (block_index BETWEEN 1 AND 5000);
ALTER INDEX eap.document_chunks_page RENAME TO document_chunks_block;

-- 4) 解析任务：page_count / progress_pages 上限 200 → 5000（语义为「块数」）。
ALTER TABLE eap.document_parse_jobs DROP CONSTRAINT document_parse_jobs_page_count_check;
ALTER TABLE eap.document_parse_jobs ADD CONSTRAINT document_parse_jobs_page_count_check
  CHECK (page_count BETWEEN 0 AND 5000);
ALTER TABLE eap.document_parse_jobs DROP CONSTRAINT document_parse_jobs_progress_pages_check;
ALTER TABLE eap.document_parse_jobs ADD CONSTRAINT document_parse_jobs_progress_pages_check
  CHECK (progress_pages BETWEEN 0 AND 5000);

-- 5) 资料表：放开格式白名单（pdf / docx），并让存储键随格式生成。
ALTER TABLE eap.documents DROP CONSTRAINT documents_filename_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_filename_check CHECK (
  length(filename) BETWEEN 1 AND 200 AND filename ~* '\.(pdf|docx)$'
  AND strpos(filename, '/') = 0 AND strpos(filename, chr(92)) = 0
  AND filename !~ '[[:cntrl:]]'
);
ALTER TABLE eap.documents DROP CONSTRAINT documents_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_storage_key_check
  CHECK (storage_key = id::text || '.' || source_type || '.enc');
ALTER TABLE eap.documents DROP CONSTRAINT documents_source_type_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_source_type_check
  CHECK (source_type IN ('pdf','docx'));
