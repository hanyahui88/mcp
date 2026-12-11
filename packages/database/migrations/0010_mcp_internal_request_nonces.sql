-- BE-07: one-time replay protection for signed MCP → Web identity assertions.
CREATE TABLE IF NOT EXISTS mcp_internal_request_nonces (
  nonce_hash BYTEA PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mcp_internal_request_nonces_hash_length_check CHECK (octet_length(nonce_hash) = 32)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS mcp_internal_request_nonces_expires_idx
  ON mcp_internal_request_nonces (expires_at);

--> statement-breakpoint
ALTER TABLE mcp_internal_request_nonces ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE mcp_internal_request_nonces FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY mcp_internal_request_nonces_gateway_policy ON mcp_internal_request_nonces
  USING (current_setting('app.internal_mcp_gateway', true) = 'true')
  WITH CHECK (current_setting('app.internal_mcp_gateway', true) = 'true');

--> statement-breakpoint
COMMENT ON TABLE mcp_internal_request_nonces IS 'MCP 内部 HMAC 请求随机数消费记录，仅可信内部网关可读写，用于防止签名请求重放。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_internal_request_nonces.nonce_hash IS '随机数的 SHA-256 摘要，BYTEA 32 字节主键，不保存原始随机数。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_internal_request_nonces.expires_at IS '随机数有效期结束时间，带时区时间戳，过期后允许清理。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_internal_request_nonces.consumed_at IS '随机数首次消费时间，带时区时间戳。';
