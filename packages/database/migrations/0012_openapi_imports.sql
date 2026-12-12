-- BE-09：异步 OpenAPI 导入记录。原始文档受大小限制并按租户隔离。
CREATE TABLE openapi_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  created_by uuid NOT NULL,
  connection_id uuid,
  source_type varchar(16) NOT NULL,
  source_url text,
  source_document text,
  options jsonb NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  locked_at timestamptz,
  result jsonb,
  error_code varchar(80),
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT openapi_imports_source_check CHECK (
    (source_type = 'url' AND source_url IS NOT NULL AND source_document IS NULL) OR
    (source_type = 'text' AND source_document IS NOT NULL AND source_url IS NULL)
  ),
  CONSTRAINT openapi_imports_status_check CHECK (status IN ('queued','processing','succeeded','failed')),
  CONSTRAINT openapi_imports_attempts_check CHECK (attempts >= 0),
  CONSTRAINT openapi_imports_document_size_check CHECK (source_document IS NULL OR octet_length(source_document) <= 1048576)
);
--> statement-breakpoint
CREATE INDEX openapi_imports_tenant_created_idx ON openapi_imports(tenant_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX openapi_imports_tenant_status_idx ON openapi_imports(tenant_id, status, created_at);
--> statement-breakpoint
ALTER TABLE openapi_imports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE openapi_imports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY openapi_imports_tenant_access ON openapi_imports FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON TABLE openapi_imports IS 'OpenAPI async imports; stores source text/URL and generated Draft preview, never auto-publishes tools.';
