# BE-07 Docker Compose 部署与运维

本部署将 stale task reclaimer 作为独立容器运行。它不暴露端口、不连接 Redis、不运行工具，也不读取或解密业务连接凭证。

## 1. 部署文件

- `Dockerfile.workers`：Node 24 + Bun 1.4.5 的最小 Worker 运行镜像。
- `compose.be07.yml`：独立调度器服务定义。
- `.env.be07.example`：环境变量模板。

生产环境将凭证通过 Secret Manager 写入部署主机的 `.env.be07`，文件权限设为仅部署用户可读（例如 `chmod 600 .env.be07`）。不要把真实凭证放入 Git、镜像或 Compose 文件。

## 2. 首次部署

先由 DBA 按 `BE-07-OUTBOX-DISPATCHER.md` 的“租户目录账号”章节创建 `mcp_tenant_scheduler`，并按普通业务角色配置 `DATABASE_URL`。两个连接串必须是不同账号：

- `DATABASE_URL`：普通业务账号，受 Tenant RLS 约束。
- `TENANT_SCHEDULER_DATABASE_URL`：仅能读取 `tenants.id`、`tenants.status` 的目录账号，必须为 `NOSUPERUSER NOBYPASSRLS)。

准备环境文件并启动：

```bash
cp .env.be07.example .env.be07
# 编辑 .env.be07，写入由 Secret Manager 注入的真实连接串
chmod 600 .env.be07
docker compose -f compose.be07.yml config
docker compose -f compose.be07.yml build --pull
docker compose -f compose.be07.yml up -d
```

如使用私有镜像仓库，可在 CI 构建并推送 `BE07_IMAGE_NAME:BE07_IMAGE_TAG`，生产主机无需本地源码构建；此时将 Compose 文件中的 `build` 配置移除或使用单独的生产 override 文件。

## 3. 验证部署

```bash
docker compose -f compose.be07.yml ps
docker compose -f compose.be07.yml logs --since=10m stale-task-reclaimer
```

启动时应看到 scheduler started，首次扫描完成后应看到 `stale task reclaimer sweep completed`。该容器的 Docker healthcheck 仅验证 PID 1 仍存活，不代表 PostgreSQL 权限或任务回收业务健康；生产监控必须另外采集结构化日志，并对连续两轮没有 sweep completed、`failedTenants > 0`、`interrupted` 增长及未知结果任务超 SLA 告警。

调度器每轮会输出租户数、扫描任务数、重排队数、中断数和失败租户数。不要把任务输入、凭证或上游响应正文写入日志。

## 4. 日常运维

```bash
# 查看运行状态和最近日志
docker compose -f compose.be07.yml ps
docker compose -f compose.be07.yml logs --tail=200 stale-task-reclaimer

# 重启 / 停止
docker compose -f compose.be07.yml restart stale-task-reclaimer
docker compose -f compose.be07.yml stop stale-task-reclaimer

# 更新镜像
docker compose -f compose.be07.yml build --pull
docker compose -f compose.be07.yml up -d --force-recreate stale-task-reclaimer
```

容器设置了 `init: true`、45 秒停止宽限期和 SIGTERM 优雅关闭。停止期间不会丢失任务状态；重新启动后调度器会重新扫描活跃租户。不要使用 `docker kill -s SIGKILL` 作为常规停止方式。

## 5. 安全边界

- Compose 服务只注入两个 PostgreSQL 连接串和调度参数。
- 不挂载 Docker Socket、宿主机目录或凭证文件目录。
- 容器只读根文件系统、丢弃 Linux capabilities、启用 no-new-privileges。
- 不开放宿主机端口，不配置 Redis 或 OpenBao。
- `TENANT_SCHEDULER_DATABASE_URL` 不得传给任务回收函数；它只负责活跃租户目录分页。
- 每个租户的任务回收始终通过普通业务账号，在事务内设置 TenantContext。

## 6. 上线验收清单

- [ ] DBA 已创建目录账号，确认 `NOSUPERUSER`、`NOBYPASSRLS`、无高权限角色成员关系。
- [ ] 目录账号可读 `tenants(id,status)`，不可读 `tenants.name` 和 `tasks`。
- [ ] `DATABASE_URL` 使用普通业务账号，缺少 TenantContext 时不能跨租户读取。
- [ ] Secret Manager 已下发 `.env.be07`，文件权限受限。
- [ ] Compose 配置检查通过，容器运行且无重启循环。
- [ ] 日志出现首次 `stale task reclaimer sweep completed`。
- [ ] 告警已接入，并验证连续无 sweep、租户失败和未知结果告警。
- [ ] 已演练 SIGTERM 停止、重启后恢复扫描。
- [ ] 已完成 `TOOL_EXECUTION_OUTCOME_UNKNOWN` 人工核对流程演练。

Compose 配置和镜像构建通过不等于生产验收完成。生产数据库权限、真实密钥注入、日志告警和故障演练仍需在目标环境执行并留存结果。
