# ADR-014：ObjectStorage Port、Provider Adapter 与对象迁移

> 决策编号：ADR-014
>
> 创建日期：2026-12-11
>
> 决策状态：已接受
>
> 决策人：项目维护者（OBJ-01/OBJ-02 实现评审）

---

## 1. 背景与问题

现有文件能力依赖本地目录。平台需要支持阿里云 OSS、AWS S3、Cloudflare R2 可配置接入，同时不能让业务代码依赖厂商 SDK，也不能在 Provider 切换时静默丢失或损坏历史对象。

## 2. 决策目标与约束

- 统一上传/下载/删除/元数据/签名 URL/分段上传 Port。
- Provider 切换不改变业务代码；历史对象迁移是独立动作。
- 迁移逐对象校验数量、大小和 SHA-256，可重试、可回滚窗口。
- 凭证由 Secret Manager/KMS 注入。

## 3. 候选方案

**方案 A：业务层直接使用厂商 SDK。** 快，但绑定厂商、切换成本高。
**方案 B：ObjectStorage Port + 多 Adapter + 独立迁移（最终选择）。**

## 4. 决策结果

<badge>已接受</badge>

1. `packages/core/src/ports/object-storage.ts` 定义统一 Port；`packages/storage` 提供 Local、S3、R2（S3 兼容）和 OSS Adapter。
2. 对象键统一为不逃逸根目录的相对路径；Local Adapter 拒绝 `..`、绝对路径、反斜杠和控制字符。
3. 上传计算并保存 SHA-256；S3/OSS 通过自定义元数据 `sha256` 记录，Local 使用 sidecar。
4. 签名 URL 仅短期有效（1–86400 秒）；调用方必须先完成租户/文件授权。
5. 迁移服务逐对象：源存在 → 计算校验和并与元数据比对 → 写入目标 → 读回目标再次校验；任一失败不标记 migrated。
6. 迁移支持 dry-run、重复执行、最大对象大小和逐对象失败隔离；不自动切换读取路径、不删除源对象。
7. 生命周期删除逐对象执行；源对象缺失视为已删除，便于重试。

## 5. 决策影响

- 正面：业务层零厂商依赖；Adapter 可契约测试；迁移可对账。
- 负面：需要维护三套 Provider 配置与凭证；真实云服务测试需要部署凭证。
- 技术债务：迁移进度/回滚标记尚未持久化到数据库；`stored_files` 读写接入和文件 HTTP API 待后续任务。
- 后续影响：OBJ-02 的运维流程必须先全量校验再切换读取 Provider。

## 6. 实施要求与验证

| 编号 | 实施事项 | 状态 |
|---|---|---|
| I-001 | ObjectStorage Port 与 Local/S3/R2/OSS Adapter | 已完成 |
| I-002 | 配置工厂与 Secret 注入边界 | 已完成 |
| I-003 | 迁移/清理服务与 Worker 处理器 | 已完成 |
| I-004 | 真实云服务与文件 API 接入 | 待部署/后续任务 |

- [x] Local/S3/OSS 契约测试（Mock SDK）。
- [x] 迁移校验、幂等、dry-run、大小限制、清理测试。
- [ ] 真实 OSS/S3/R2 网络、权限和签名 URL 验证。

## 7. 相关文档

- TECHNICAL-DESIGN.md 7.8。
- DATABASE-DESIGN.md 3.7（stored_files）。
- ADR-008（对象存储 Provider 抽象）。