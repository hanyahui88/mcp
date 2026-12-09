# ADR-008：统一对象存储接口与可选 Provider

- 状态：Accepted（目标架构决策；工程迁移待独立 PR）
- 日期：2026-12-09
- 关联：SPEC V2.7、TECHNICAL-DESIGN V2.7、DATABASE-DESIGN V2.7

## 背景

平台文件与对象数据需要脱离应用本地磁盘，并支持根据部署环境、区域、成本和合规要求选择对象存储厂商。业务模块不应与单一厂商 SDK 耦合。

## 决策

1. 定义统一 `ObjectStorage` Port，业务模块只依赖该接口。
2. 提供三个 Infrastructure Provider：阿里云 OSS、AWS S3、Cloudflare R2。
3. 每个部署环境通过受控配置选择默认 Provider，并配置 Endpoint/Region、Bucket、凭证及厂商特有参数。
4. 统一接口覆盖平台实际需要的上传、下载/流读取、删除、对象元数据/存在性检查和短期签名 URL；分段上传等能力以显式 capability 表达。
5. 文件元数据保存实际 Provider、Bucket/逻辑容器、Object Key、ETag/校验和等定位信息，确保切换配置后仍可定位历史对象。
6. Provider 凭证存放在 Secret Manager/KMS 管理的秘密配置中，不保存明文到数据库或代码。
7. 切换 Provider 不自动迁移已有对象；必须执行显式迁移任务、校验对象完整性、切换引用并保留回滚方案。
8. 本地文件存储只作为开发/测试适配器，不作为 SaaS 生产默认方案。
9. Worker 仅在任务需要时获得当前 Provider 的最小对象存储权限；MCP Server 不直接访问对象存储。

## 不选择

- 不在业务模块中直接调用 OSS/S3/R2 厂商 SDK。
- 不把三家 Provider 假设为能力完全一致。
- 不通过仅修改全局 Bucket/Endpoint 配置来完成数据迁移。

## 后果

需要分别验证三家 Provider 的签名、Endpoint、Region、分段上传、生命周期、加密、费用和删除语义。统一接口需显式处理能力差异；不能支持的能力应返回稳定错误或使用受控替代流程。
