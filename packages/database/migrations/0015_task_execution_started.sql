-- TASK-02：区分“尚未触达上游”与“上游副作用结果不确定”的崩溃恢复。
ALTER TABLE task_attempts
  ADD COLUMN execution_started_at timestamptz;
--> statement-breakpoint
-- 迁移时仍在运行的 attempt 无法判断是否已触达上游，按已开始处理，避免升级窗口内被自动重放。
UPDATE task_attempts
  SET execution_started_at = started_at
  WHERE status = 'running';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.execution_started_at IS 'Worker 开始调用上游前写入的时间；非空表示可能已产生外部副作用，租约过期后不得自动重放，只能人工确认。';
--> statement-breakpoint