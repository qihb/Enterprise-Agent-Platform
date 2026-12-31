-- 资料格式扩展（Markdown / 纯文本 / Excel 接入）：在既有「块 + 定位符」模型上放开约束，不新增表。
-- 目标：让 source_type / filename 白名单放开到 md、txt、xlsx；
-- 让 document_blocks.locator_type 放开到 line（文本行）、sheet（工作表）；
-- 并把「仅标题块带标签」放宽为「标题块与工作表块可带标签」。
-- 存量 PDF / DOCX 的块与密文 AAD 口径不变，继续可解密。

-- 1) 资料表：文件名后缀白名单放开到 pdf/docx/md/txt/xlsx。
ALTER TABLE eap.documents DROP CONSTRAINT documents_filename_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_filename_check CHECK (
  length(filename) BETWEEN 1 AND 200 AND filename ~* '\.(pdf|docx|md|txt|xlsx)$'
  AND strpos(filename, '/') = 0 AND strpos(filename, chr(92)) = 0
  AND filename !~ '[[:cntrl:]]'
);

-- 2) 资料表：来源类型白名单放开。
ALTER TABLE eap.documents DROP CONSTRAINT documents_source_type_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_source_type_check
  CHECK (source_type IN ('pdf','docx','md','txt','xlsx'));

-- 3) 资料表：体积下限按格式区分。PDF/DOCX/XLSX 由存储层魔数保证 ≥5 字节；文本格式可小到 1 字节（如「# A」）。
ALTER TABLE eap.documents DROP CONSTRAINT documents_size_bytes_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_size_bytes_check CHECK (
  size_bytes >= (CASE WHEN source_type IN ('md','txt') THEN 1 ELSE 5 END)
  AND size_bytes <= 104857600
);

-- 4) 块表：定位类型放开到 line（文本行）与 sheet（工作表）。
ALTER TABLE eap.document_blocks DROP CONSTRAINT document_blocks_locator_type_check;
ALTER TABLE eap.document_blocks ADD CONSTRAINT document_blocks_locator_type_check
  CHECK (locator_type IN ('page','heading','paragraph','line','sheet'));

-- 5) 块表：定位标签约束由「仅标题块带标签」放宽为「标题块与工作表块带标签，其余不带」。
--    015 中的该表级 CHECK 未命名，PostgreSQL 依创建顺序自动命名为 document_blocks_check1；
--    列级长度 CHECK 已占用 document_blocks_locator_label_check，故新约束另起名。
ALTER TABLE eap.document_blocks DROP CONSTRAINT document_blocks_check1;
ALTER TABLE eap.document_blocks ADD CONSTRAINT document_blocks_locator_label_pair_check
  CHECK ((locator_type IN ('heading','sheet')) = (locator_label IS NOT NULL));
