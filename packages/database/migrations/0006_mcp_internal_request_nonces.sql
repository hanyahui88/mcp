-- BE-07: one-time replay protection for signed MCP → Web identity assertions.
CREATE TABLE IF NOT EXISTS mcp_internal_request_nonces (
  nonce_hash BYTEA PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mcp_internal_request_nonces_hash_length_check CHECK (octet_length(nonce_hash) = 32)
);
CREATE INDEX IF NOT EXISTS mcp_internal_request_nonces_expires_idx
  ON mcp_internal_request_nonces (expires_at);
