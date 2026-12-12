# ADR-012：Skill 版本、发布与运行时可见性模型

> 决策编号：ADR-012
>
> 创建日期：2026-12-11
>
> 决策状态：已接受
>
> 决策人：项目维护者（BE-10 实现评审）

---

## 1. 背景与问题

现有 Skills 由 MCP Server 从 `skills/` 目录加载，缺少平台/租户作用域、版本和发布管理。SPEC 7.12 要求支持列表、编辑、发布、禁用、版本管理和内容预览，同时不得破坏现有商标 Skill 的 MCP Skills 协议行为。

## 2. 决策目标与约束

### 2.1 决策目标

- 平台/租户 Skill 作用域清晰，租户之间不可见。
- Skill 内容版本不可变，发布/回滚只切换 `current_version`。
- 内容禁止包含业务 Token、模型 Key 或平台密钥。
- 现有 `src/skills/runtime.ts` 和 `skills/trademark-import/SKILL.md` 行为不变。

### 2.2 约束条件

| 约束 | 说明 |
|---|---|
| 技术约束 | 新增 `skills`/`skill_versions` 表，沿用 PostgreSQL RLS |
| 业务约束 | 发布不代表模型自动执行，运行时仍需匹配/加载 |
| 兼容性约束 | 不修改 MCP Server 的 filesystem Skills 加载路径 |

## 3. 候选方案

### 方案 A：继续使用文件系统 Skills

无法满足多租户、版本、发布和审计要求。

### 方案 B：数据库 Skill 目录 + 独立运行时目录（最终选择）

管理端写数据库；SaaS Runtime 通过 `SkillRuntimeCatalog` 读取已发布版本；MCP Server 保持原路径。

## 4. 决策结果

<badge>已接受</badge>

**最终选择：** 方案 B。

**决策内容：**

1. `skills` 保存 owner_scope、tenant_id、name、description、status、current_version；平台名称和租户名称分别唯一。
2. `skill_versions` 保存不可变 content 和 SHA-256 digest；同一 Skill 版本号递增。
3. 生命周期：Draft 可修改元数据并追加版本；发布切换 `current_version`；禁用保留版本；deprecated 不可逆。
4. 回滚复用发布语义，把旧版本重新设为当前版本，不覆盖历史。
5. RLS：平台 Draft 仅 Platform Admin 可见；普通租户只能读取已发布平台 Skill 和自有 Skill。
6. 运行时 `SkillRuntimeCatalog` 每次读取前复核成员关系，只返回已发布版本；平台 Skill 优先于同名租户 Skill。
7. 内容扫描拒绝 Authorization/Token 赋值、已知 Key 前缀、私钥和 JWT；错误只报告行号，不回显内容。
8. 现有 filesystem Skill 解析测试保持通过，商标 Skill 正文通过敏感信息扫描。

## 5. 决策理由

- 安全：敏感内容在写入前拒绝；运行时只读发布版本；RLS 隔离租户。
- 可维护性：版本不可变 + 指针切换，发布/回滚简单且可审计。
- 兼容性：MCP Server 的 SDK Skills 加载不受影响。

## 6. 决策影响

- 正面：Skill 管理与 SaaS 运行时目录可独立演进。
- 负面：平台级审计通道尚不可用（audit_logs 要求 tenant_id），平台操作暂未写审计。
- 技术债务：SaaS Runtime 与 MCP Server filesystem Skills 尚未统一；平台操作审计待后续任务。
- 后续影响：Skill 运行时接入应由 BE-08/BE-10 后续入口调用 `SkillRuntimeCatalog`；MCP Server 可逐步切换。

## 7. 实施要求

| 编号 | 实施事项 | 负责人 / 模块 | 状态 |
|---|---|---|---|
| I-001 | `skills`/`skill_versions` 迁移与 RLS | `packages/database` | 已完成 |
| I-002 | Skill 仓储、版本与发布 | SkillRepository | 已完成 |
| I-003 | 内容校验、敏感扫描与管理服务 | `apps/web/src/modules/skills` | 已完成 |
| I-004 | 运行时已发布目录 | SkillRuntimeCatalog | 已完成 |
| I-005 | 平台审计通道与运行时接线 | 后续任务 | 待开始 |

## 8. 验证方式

- [x] 名称/描述/内容校验和敏感信息扫描测试通过。
- [x] 版本摘要、frontmatter 兼容和可见性过滤测试通过。
- [x] 现有商标 Skill 正文通过扫描。
- [ ] PostgreSQL 版本/发布/可见性集成测试在 CI 执行（本地无数据库）。

## 9. 相关文档与决策

- SPEC.md 7.12。
- DATABASE-DESIGN.md 3.6。
- ADR-005（PostgreSQL RLS）。

## 10. 决策变更记录

| 日期 | 变更内容 | 原因 |
|---|---|---|
| 2026-12-11 | 创建 ADR | BE-10 Skill 版本与运行时可见性 |

## 11. 后续复审

**触发条件：** 需要统一 MCP server filesystem Skills、增加平台审计或 Skill 运行时的版本绑定策略时。
**复审结论：** 待确认。