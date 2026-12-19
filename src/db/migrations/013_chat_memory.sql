-- 全局问答窗口的聊天记忆：按登录用户归属的问答消息，只追加、不更新。
-- 消息正文只服务「关窗重开 / 刷新 / 切页续聊」，不参与问答口径与权限判定；
-- 严格最小权限：回收 PUBLIC，仅授予 eap_v1_app 的 SELECT / INSERT / DELETE（不授 UPDATE）。

CREATE TABLE eap.chat_messages (
  id uuid PRIMARY KEY,
  user_key text NOT NULL CHECK (user_key <> '' AND user_key !~ '^[[:space:]]|[[:space:]]$'),
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 4000),
  -- 助手回复的引用列表，供重开时还原出处；可空，给值必须是数组。
  citations jsonb CHECK (citations IS NULL OR jsonb_typeof(citations) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_messages_user_recent ON eap.chat_messages (user_key, created_at DESC, id DESC);

REVOKE ALL ON eap.chat_messages FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON eap.chat_messages TO eap_v1_app;
