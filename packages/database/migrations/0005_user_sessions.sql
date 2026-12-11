-- BE-02：Web OIDC 登录会话；Token 仅以 SHA-256 哈希形式持久化。
CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  token_hash bytea NOT NULL,
  issuer text NOT NULL,
  subject text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_sessions_token_hash_length_check CHECK (octet_length(token_hash) = 32),
  CONSTRAINT user_sessions_subject_nonempty_check CHECK (length(trim(subject)) > 0),
  CONSTRAINT user_sessions_issuer_nonempty_check CHECK (length(trim(issuer)) > 0),
  CONSTRAINT user_sessions_expiry_check CHECK (expires_at > created_at)
);
--> statement-breakpoint
COMMENT ON TABLE user_sessions IS 'Web 登录会话；仅保存随机不透明 Session Token 的 SHA-256 哈希，支持服务端过期和即时撤销。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.id IS '会话记录唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.user_id IS '所属平台用户标识；UUID 逻辑引用 users.id；应用层校验，不创建物理外键。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.token_hash IS '随机 Session Token 的 SHA-256 哈希；BYTEA；不得保存原始 Token。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.issuer IS 'OIDC 身份发行者；用于会话身份一致性检查。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.subject IS 'OIDC 主体标识；与 issuer 共同标识外部身份。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.expires_at IS '会话过期时间；带时区时间戳；过期后不可继续使用。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.revoked_at IS '会话撤销时间；带时区时间戳；未撤销时为空。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.last_seen_at IS '最近一次成功使用时间；带时区时间戳；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN user_sessions.created_at IS '会话创建时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX user_sessions_token_hash_uidx ON user_sessions(token_hash);
--> statement-breakpoint
CREATE INDEX user_sessions_user_expires_idx ON user_sessions(user_id, expires_at);
