-- TASK-02：为 Outbox 分发增加租约，允许 Worker 崩溃后安全重新认领。
ALTER TABLE outbox_events
  ADD COLUMN locked_at timestamptz;
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.locked_at IS 'Outbox 分发租约时间；processing 超过租约后可被其他 Worker 重新认领。';
--> statement-breakpoint
DROP INDEX outbox_events_dispatch_idx;
--> statement-breakpoint
CREATE INDEX outbox_events_dispatch_idx ON outbox_events(status, available_at, locked_at);
--> statement-breakpoint
