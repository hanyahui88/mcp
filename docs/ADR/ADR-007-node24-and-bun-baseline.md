# ADR-007：Node.js 24 与 Bun 工程基线

- 状态：Accepted（目标架构决策；工程迁移待独立 PR）
- 日期：2026-12-09
- 关联：SPEC V2.7、TECHNICAL-DESIGN V2.7

## 背景

工程需要统一本地开发、Docker、CI、Web、MCP Server、Worker 和脚本的运行环境与依赖解析，避免 Node 版本和包管理器分裂。

## 决策

1. 所有工程运行环境统一使用 Node.js 24，不保留 Node.js 22 作为过渡或回退基线。
2. 包管理、Workspace 和脚本统一使用 Bun。
3. 仓库唯一依赖锁文件为 `bun.lock`；使用 Bun 的安装与脚本命令。
4. Docker、GitHub Actions、本地开发文档、package.json engines 和所有部署入口必须对齐 Node.js 24。
5. Bun 版本应固定并在 CI 中使用可复现安装；Node.js 24 是运行时，Bun 是包管理/脚本工具。
6. 不在本次文档 PR 中修改运行配置、依赖或锁文件；通过独立工程迁移 PR 实施并验证。

## 不选择

- 不保留 Node.js 22 作为备用版本。
- 不混用 npm install/npm ci 与 Bun。
- 不同时维护 package-lock.json、npm-shrinkwrap.json 等第二套锁文件。

## 后果

Node 24 和 Bun 的升级需覆盖 Docker 构建、CI、测试、MCP SDK/Express/Provider SDK 兼容性及部署验证。只有工程迁移 PR 实际完成并通过验证后，才可将实现状态标记为完成。
