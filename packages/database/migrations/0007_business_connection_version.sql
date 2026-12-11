-- BE-04：为业务连接增加乐观锁配置版本，防止并发覆盖更新。
ALTER TABLE business_connections
  ADD COLUMN config_version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE business_connections
  ADD CONSTRAINT business_connections_config_version_check CHECK (config_version > 0);
--> statement-breakpoint
COMMENT ON COLUMN business_connections.config_version IS '连接配置版本号；正整数；每次配置或启停状态变更递增，用于乐观锁并发控制。';
