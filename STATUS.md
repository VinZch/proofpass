# ProofPass 当前状态

更新于 2026-12-03。历史状态和测试口径见 [CHANGELOG.md](CHANGELOG.md)。

| 范围 | 当前状态 |
| --- | --- |
| 合约源码 | v3 包含提案人撤回、达到阈值时原子执行、失陷密钥版本处置、停用签发地址撤销和撤销时间 |
| Sepolia | v3 基础版与治理版均已达到 `finalized`，两个本地前端配置已切换。见 [部署对照](deployment/DEPLOYMENTS.md) |
| 前端 | 默认进入核验区，支持凭证文件、分享链接和凭证编号查询。签发前持久化草稿，核验结论分为通过、需注意和不通过 |
| 工程验证 | 78 个 Node 用例、2 套 Playwright 浏览器流程、类型检查、格式检查、产物一致性和 140 份证据哈希校验通过 |
| 静态检查 | Slither 高危门槛通过，报告含区块时间戳相关提示。npm 开发依赖审计仍有 6 项告警 |
| 证据 | 正式历史证据索引为 [evidence/manifest.json](evidence/manifest.json)。`npm run evidence:index` 生成表格，`npm run evidence:verify` 验证哈希 |
| 版本与站点 | 本地已准备 CI 与 Pages 工作流，远端继续从历史发布分支提供站点 |

## 未完成

- 完成 v3 签发权限初始化与实际链上业务验收。
- 源码推送后，将 GitHub 默认分支切换为 `source`，在 Pages 设置中切换到 GitHub Actions，再从源码分支运行发布工作流。
- 完成团队现场取证、现实机构与持有人身份查验和学校审批流程。
- 仓库目录迁移、全量前端状态重构、全量 TypeScript 检查及 Solidity 覆盖率门槛属于后续工程事项。
- W3C VC / EIP-712 互通、治理成员轮换和信任链升级属于后续工作。
