# ProofPass 当前状态

更新于 2026-12-12。历史状态和测试口径见 [CHANGELOG.md](CHANGELOG.md)。

## 2026-12-12 GitHub Pages 发布

`source` 的 `aa6934f` 已发布到 GitHub Pages，资源版本为 `7e3a9bd77851608e`。统一判定、固定区块读取、批量核验和持有人出示会话保护已生效。[远程 CI](https://github.com/VinZch/proofpass/actions/runs/48985313978) · [发布记录](https://github.com/VinZch/proofpass/actions/runs/48985314019) · [线上工作台](https://vinzch.github.io/proofpass/upgrade/)

北京时间 22:29 禁用浏览器缓存完成复验，31 个公开文件与构建清单哈希一致。四例单张查询在 Sepolia 区块 12322865 完成，四例批量查询共用区块 12322866，逐条结论一致。[公开资源清单](deployment/public-site/manifest.json) · [线上核验报告](evidence/sepolia-v3-pages-verification-2026-12-12.json)

## 2026-12-03 历史快照

| 范围 | 当时状态 |
| --- | --- |
| 合约源码 | v3 包含提案人撤回、达到阈值时原子执行、失陷密钥版本处置、停用签发地址撤销和撤销时间 |
| Sepolia | v3 基础版与治理版已部署并初始化签发权限。主业务流程已验收，9 笔业务交易和 1 笔测试 Gas 转账均已达到 `finalized`。见 [部署对照](deployment/DEPLOYMENTS.md) 和 [v3 验收](P0验收记录.md#sepolia-v3-验收2026-12-03) |
| 前端 | 默认进入核验区，支持凭证文件、分享链接和凭证编号查询。签发前持久化草稿，核验结论分为通过、需注意和不通过 |
| 持有人出示 | 带钱包绑定的 v4 凭证包已上线。签发、挑战、签名、验收和重放拒绝通过本地浏览器端到端测试。线上只读复核确认 v3 对照凭证通过，未登记的 v4 样本无法发起挑战。见 [操作步骤](upgrade/升级说明.md#持有人一次性出示) |
| 工程验证 | 89 个本地 Node 用例、两套 Playwright 浏览器回归、类型检查、格式检查、产物一致性和 143 份证据哈希校验通过。Sepolia 的 5 个无钱包核验场景、线上更正回执重查和独立对照凭证复核均通过 |
| 静态检查 | Slither 高危门槛通过，报告含区块时间戳相关提示。npm 开发依赖审计仍有 6 项告警 |
| 证据 | 正式历史证据索引为 [evidence/manifest.json](evidence/manifest.json)。`npm run evidence:index` 生成表格，`npm run evidence:verify` 验证哈希 |
| 版本与站点 | 持有人出示功能已从 `source` 的 `c31f709` 发布到 GitHub Pages。2026-12-03 北京时间 23:40 复核线上资源版本 `a45f12bb2f21b0ee`。[发布记录](https://github.com/VinZch/proofpass/actions/runs/47141083863) · [线上治理页](https://vinzch.github.io/proofpass/upgrade/) |

## 未完成

- 完成团队现场取证、现实机构与持有人身份查验和学校审批流程。
- 仓库目录迁移、全量前端状态重构、全量 TypeScript 检查及 Solidity 覆盖率门槛属于后续工程事项。
- W3C VC / EIP-712 互通、治理成员轮换和信任链升级属于后续工作。

## 2026-12-12 本地实施复查

基线源码 `fc1ec06`。本地前端候选读取 Sepolia 的 v3 基础与治理部署。基础凭证格式仍为 v2，治理凭证为 v3 或持有人钱包绑定 v4。北京时间 19:12 在区块 12321949、12321950 重新导入四例，报告保存在[四例导出](evidence/sepolia-v3-four-case-2026-12-12.json)。本轮课程候选和现场材料的验收范围见[执行与问题记录](ProofPass_执行与问题记录_2026-12-12.md)。
