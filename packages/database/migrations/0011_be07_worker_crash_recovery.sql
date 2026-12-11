-- BE-07: distinguish a worker crash before upstream execution from an ambiguous in-flight side effect.
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;
--> statement-breakpoint
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check
  CHECK (status IN ('queued','running','succeeded','failed','cancelled','expired','interrupted'));
--> statement-breakpoint
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_completion_check;
--> statement-breakpoint
ALTER TABLE tasks ADD CONSTRAINT tasks_completion_check
  CHECK (status NOT IN ('succeeded','failed','cancelled','expired','interrupted') OR completed_at IS NOT NULL);
--> statement-breakpoint
ALTER TABLE task_attempts ADD COLUMN execution_started_at TIMESTAMPTZ;
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.execution_started_at IS '首次调用统一工具执行服务前的时间；为空可证明该尝试尚未进入上游执行边界，非空表示外部副作用结果可能不确定。';
--> statement-breakpoint
ALTER TABLE task_attempts DROP CONSTRAINT IF EXISTS task_attempts_status_check;
--> statement-breakpoint
ALTER TABLE task_attempts ADD CONSTRAINT task_attempts_status_check
  CHECK (status IN ('running','succeeded','failed','cancelled','interrupted'));
--> statement-breakpoint
COMMENT ON COLUMN tasks.status IS '任务状态；queued/running/succeeded/failed/cancelled/expired/interrupted；interrupted 表示执行结果不确定或需人工核查。';
