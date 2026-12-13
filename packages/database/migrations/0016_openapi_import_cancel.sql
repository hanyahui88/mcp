-- API-03：OpenAPI 导入支持显式取消。
ALTER TABLE openapi_imports DROP CONSTRAINT openapi_imports_status_check;
--> statement-breakpoint
ALTER TABLE openapi_imports ADD CONSTRAINT openapi_imports_status_check
  CHECK (status IN ('queued', 'processing', 'succeeded', 'failed', 'cancelled'));
--> statement-breakpoint
COMMENT ON COLUMN openapi_imports.status IS '导入状态：queued/processing/succeeded/failed/cancelled；取消后不再生成 Draft。';
--> statement-breakpoint