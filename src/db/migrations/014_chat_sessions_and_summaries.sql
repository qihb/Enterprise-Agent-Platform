-- 多会话聊天记忆与会话滚动摘要。
-- 目标：每个登录用户可保留多条独立会话；标题、消息正文与摘要统一复用 DOCUMENT_ENCRYPTION_KEY 加密落库；
-- 存量明文消息平滑归并到默认会话，读取层兼容旧明文行。
-- 权限：chat_sessions 需维护活跃时间与标题，故授予 UPDATE；chat_messages 与 chat_summaries 仍严格只追加（不授 UPDATE）。

-- 1) 会话表：按最近活跃倒序展示历史会话。
CREATE TABLE eap.chat_sessions (
  id uuid PRIMARY KEY,
  user_key text NOT NULL CHECK (user_key <> '' AND user_key !~ '^[[:space:]]|[[:space:]]$'),
  -- 新会话一律加密写入首问前 30 字的密文；仅迁移自动补建的存量「历史对话」兜底会话可为空并由应用层显示默认标题。
  title_cipher bytea CHECK (title_cipher IS NULL OR octet_length(title_cipher) BETWEEN 28 AND 4096),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_sessions_user_active ON eap.chat_sessions (user_key, updated_at DESC, id DESC);

REVOKE ALL ON eap.chat_sessions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON eap.chat_sessions TO eap_v1_app;

-- 2) 消息表改造：新增会话外键与密文列，放宽旧明文列为可空。
ALTER TABLE eap.chat_messages ADD COLUMN session_id uuid;
ALTER TABLE eap.chat_messages ADD COLUMN content_cipher bytea
  CHECK (content_cipher IS NULL OR octet_length(content_cipher) BETWEEN 28 AND 1048604);
ALTER TABLE eap.chat_messages ALTER COLUMN content DROP NOT NULL;
ALTER TABLE eap.chat_messages DROP CONSTRAINT IF EXISTS chat_messages_content_check;

-- 存量兼容：为已有消息但无会话的用户补建一条默认历史会话并回填 session_id。
DO $$
DECLARE
  account text;
  sid uuid;
BEGIN
  FOR account IN SELECT DISTINCT user_key FROM eap.chat_messages WHERE session_id IS NULL LOOP
    sid := gen_random_uuid();
    INSERT INTO eap.chat_sessions (id, user_key, title_cipher, created_at, updated_at)
      VALUES (sid, account, NULL, now(), now());
    UPDATE eap.chat_messages SET session_id = sid WHERE user_key = account AND session_id IS NULL;
  END LOOP;
END $$;

ALTER TABLE eap.chat_messages ALTER COLUMN session_id SET NOT NULL;
ALTER TABLE eap.chat_messages ADD CONSTRAINT chat_messages_session_fk
  FOREIGN KEY (session_id) REFERENCES eap.chat_sessions(id) ON DELETE CASCADE;
-- 新写入一律只写 content_cipher 且 content 为空；旧明文行两者至少存其一。
ALTER TABLE eap.chat_messages ADD CONSTRAINT chat_messages_body_present
  CHECK (content IS NOT NULL OR content_cipher IS NOT NULL);

CREATE INDEX chat_messages_session_recent
  ON eap.chat_messages (user_key, session_id, created_at DESC, id DESC);

-- 3) 滚动摘要表：按会话隔离，只追加、不更新。摘要点之后的消息未超阈值时不再压缩。
CREATE TABLE eap.chat_summaries (
  id uuid PRIMARY KEY,
  user_key text NOT NULL CHECK (user_key <> '' AND user_key !~ '^[[:space:]]|[[:space:]]$'),
  session_id uuid NOT NULL REFERENCES eap.chat_sessions(id) ON DELETE CASCADE,
  -- 标识该会话已压缩到哪一条消息为止，用于定位未压缩区间。
  through_message_id uuid NOT NULL,
  summary_cipher bytea NOT NULL CHECK (octet_length(summary_cipher) BETWEEN 28 AND 1048604),
  message_count integer NOT NULL CHECK (message_count > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_summaries_session_recent
  ON eap.chat_summaries (user_key, session_id, created_at DESC, id DESC);

REVOKE ALL ON eap.chat_summaries FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON eap.chat_summaries TO eap_v1_app;
