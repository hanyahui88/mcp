-- TASK-02：记录 Worker 对任务执行的心跳；BullMQ stalled job 重投后可恢复过期 attempt。
ALTER TABLE task_attempts
  ADD COLUMN heartbeat_at timestamptz;
--> statement-breakpoint
UPDATE task_attempts
  SET heartbeat_at = started_at
  WHERE status = 'running';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.heartbeat_at IS 'Worker 最近一次执行心跳；超过 TASK_ATTEMPT_LEASE_MS 未更新时，stalled job 可安全恢复该 attempt。';
--> statement-breakpoint
CREATE INDEX task_attempts_running_lease_idx
  ON task_attempts(status, heartbeat_at)
  WHERE status = 'running';
--> statement-breakpoint
