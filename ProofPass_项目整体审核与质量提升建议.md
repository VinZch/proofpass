# ProofPass 项目整体审核与质量提升建议

> 审核对象：本地仓库 `/Users/vinch/Desktop/区块链`（远端 `VinZch/proofpass`，`main` @ `7dbe20f`）
> 审核日期：2026-11-30 · 审核范围：合约、协议、前端、脚本/测试、工程化、文档
> 前端专项建议见单独文档 [ProofPass_前端修改建议.md](ProofPass_前端修改建议.md)

## 0. 基线检查结果（本机实跑）

| 检查 | 结果 |
|---|---|
| `npm run lint` | ✅ 通过 |
| `npm run format:check` | ✅ 通过（但 `*.html`、`chain/*.css`、`upgrade/*.css`、`*.sol` 被 `.prettierignore` 排除，等于没检查） |
| `npm test` | ✅ 70 例：69 通过 / 1 跳过（需 `test:vm`） |
| `npm run check:artifacts` | ✅ 源码、ABI、冻结部署材料、配置哈希一致 |
| `npm run evidence:verify` | ✅ 136 份证据与 manifest 一致 |
| 运行时告警 | ⚠️ Ganache 的 µWS 原生模块不兼容 Node 26，回退到 JS 实现 |

## 1. 总评

| 维度 | 评分 | 一句话 |
|---|---|---|
| 信任边界与文档诚实度 | **9/10** | `SECURITY.md` 主动写清楚了“系统保证不了什么”，课程项目里很少见 |
| 合约安全与设计 | **6/10** | 基本权限正确；但治理合约有**单成员否决漏洞**，密钥泄露后的应急处置也不完整 |
| 前端正确性与健壮性 | **6.5/10** | 回执和最终性分开判断、检查区块新鲜度、只用 `textContent` 渲染，这些都做得好；但**盐值有丢失风险**，核验时也没查签发方当前状态 |
| 用户体验 | **6/10** | 无障碍基础不错；信息架构按开发者视角组织，核验方路径太深，两套前端视觉风格不统一 |
| 测试 | **7/10** | 有真实 EVM 集成测试；但测试把漏洞行为写成了期望结果，用例粒度也偏粗 |
| 工程化与仓库卫生 | **5.5/10** | 课程交付物和源码混在一起，HTML/CSS 是手工压缩的，一次性 UI 检查脚本越积越多，CI 还没合并 |

**优点（应保留）**

- 广播成功不当作交易成功：[chain/transaction.js](chain/transaction.js#L31-L76) 先核对回执状态、区块哈希和 `finalized`，最后才报“已入块成功”。
- 查询前固定区块，并检查区块新鲜度和是否重组；钱包批准前再核对一次账户和链 ID。
- 前端没有 `innerHTML` 注入面，离线页也统一用了 `escapeHtml`。
- 证据 manifest 带哈希，测试输出和证据分开存放；有 artifacts 一致性检查。
- 无障碍基础：skip-link、tablist 支持方向键、`aria-live`、`prefers-reduced-motion`、出错时自动聚焦到错误字段。

---

## 2. 关键问题清单（按优先级）

### 🔴 P0：必须修复

#### P0-1 治理合约：任意一名治理成员可以否决已获 2/3 批准的提案

[contracts/ProofPassGoverned.sol](contracts/ProofPassGoverned.sol#L92-L99)

```solidity
require(msg.sender == proposer[id] || p.approvals >= threshold, "cancel/threshold");
```

`p.approvals` 是这条提案自己的**赞成票数**，不是取消票数。A 提案、B 批准后 approvals=2，此时**第三名成员 C（哪怕已被攻破）可以单独调用 `cancel`**。批准和执行是两笔交易，C 只要在两者之间插进一笔取消，就能否决所有提案。这和注释里的设计意图（*keeps one compromised governor from vetoing*）正好相反。

现有测试还把这个行为写成了期望结果：[tests/upgrade.test.mjs](tests/upgrade.test.mjs#L176-L178)（`s[1]` 批准后 `s[2]` 取消成功）。

**修复建议**（两种选一）：
1. **最简单**：只有提案人能撤回，而且仅限其他人尚未批准时（`msg.sender == proposer[id] && p.approvals == 1`）；其余情况等 `deadline` 自然过期（最长 7 天）。
2. **取消也走阈值**：单独记录取消票，`cancelVotes >= threshold` 才生效。

两种方案都应同时加上“批准即执行”（`approve` 达到阈值时自动执行，或新增 `approveAndExecute`），把可被插队的时间窗口降到 0。然后把上面那条测试改成断言 `s[2]` 取消**失败**。

> **重要**：v2 尚未部署，现在修复不影响任何链上状态。建议在 v2 重新部署之前完成。

#### P0-2 签发流程：盐值（salt）可能丢失，导致凭证永远无法核验

- 基础版 [chain/app.js](chain/app.js#L137-L168)：凭证包只在 `adapter.issue` **确认成功之后**才自动下载。如果等回执超过 120 秒（[chain/transaction.js](chain/transaction.js#L144)）、页面被关闭或刷新，交易可能已经上链，但带盐的凭证包从未落盘。链上承诺因此**永远对不上**。
- 升级版 [upgrade/app.js](upgrade/app.js#L393-L442)：发交易前会 `setPackage` 进内存，但不自动下载，也不持久化；只有交易哈希写进了 `sessionStorage`。

**修复**：调用 `eth_sendTransaction` **之前**，把草稿凭证包写进 `localStorage`/IndexedDB（键里包含 credentialId），并强制或提示用户先下载“待确认草稿”；确认后再更新状态。页面启动时检测到未完成的草稿，就提示恢复。

#### P0-3 核验结果没有考虑签发方当前状态（密钥泄露场景下会误判）

- 基础版 [chain/protocol.js](chain/protocol.js#L70-L83) 只读 `getRecord`，**不查 `issuers(issuer)`**。合约里被停用的签发方无法再撤销自己的记录（[contracts/ProofPassRegistry.sol](contracts/ProofPassRegistry.sol#L44-L48)），管理员也没有撤销权限。结果是：泄露密钥签出的伪造凭证，在停用之后**仍会显示“技术核验通过”**。
- 升级版 [upgrade/protocol.js](upgrade/protocol.js#L83-L86) 已经返回 `institutionEnabled`，但 `technicalPass` 没有用到它。

**修复**：把结论改为三档：**通过 / 需注意 / 不通过**。签发方或机构已停用、`keyEpoch < 当前 epoch` 时，显示“需注意”并给出说明。合约层的配套建议见 §3.1。

### 🟠 P1：强烈建议

| # | 问题 | 位置 | 建议 |
|---|---|---|---|
| P1-1 | 撤销原因只存了不加盐的 `SHA-256(原因文本)`，原文本没有任何地方保存，所以既**无法复核**，短文本又**可以被字典枚举** | [upgrade/app.js](upgrade/app.js#L91-L92) | 生成“撤销说明包”（原因 + 盐）供下载；链上记录 `SHA256(salt‖reason)` |
| P1-2 | `eth_call` 按区块号查询后再比对哈希，仍有竞态 | [chain/adapters.js](chain/adapters.js#L124-L135)、[upgrade/adapter.js](upgrade/adapter.js#L60-L70) | 改用 EIP-1898：`eth_call(tx, { blockHash })`，直接绑定到具体区块 |
| P1-3 | 每次查询都重新执行 `getDeploymentInfo`（拉完整字节码、部署回执和区块），一次查询要 5～7 次 RPC 调用 | [chain/adapters.js](chain/adapters.js#L123) | 部署核验结果按会话缓存（或保留 N 分钟），查询只复核 `chainId` |
| P1-4 | 只依赖单一 RPC（PublicNode） | `config.json` | 配 2 个 RPC，对比区块哈希和记录，不一致就报警。代价小，能明显缩小 RPC 作恶这一信任点 |
| P1-5 | 测试依赖已停止维护的 Ganache，在 Node 26 下已经出现原生模块告警 | [scripts/evm.mjs](scripts/evm.mjs) | 换成 Hardhat 3 / EDR（纯 npm 包，进程内运行，**不需要安装系统二进制**），正好解决 STATUS.md 里提到的顾虑 |
| P1-6 | CI 工作流放在未合并的 `ci-workflow` 分支上，这个分支还会删掉 LICENSE/SECURITY/STATUS | 本地分支 `ci-workflow` | 只把 `.github/workflows/ci.yml` cherry-pick 到 `main`/`source` |
| P1-7 | GitHub 默认分支 `main` 放的是 Pages 发布产物，访客打开仓库看不到源码 | [README.md](README.md#L15) | 默认分支改为源码分支，Pages 改用 Actions（`actions/deploy-pages`）从构建产物发布 |

### 🟡 P2：建议改进

- 合约 `require` 把多个条件合在一条里，用的是 `"issuer/empty"`、`"expiry/duplicate"` 这类复合字符串，前端只能靠正则猜原因（[upgrade/app.js](upgrade/app.js#L34-L58)）。改用 **custom errors**（`error NotIssuer(); error Duplicate(bytes32 id);`），前端按 selector 精确映射错误提示。
- 基础版合约把多条语句挤在一行，结构体定义写成单行，NatSpec 也缺失；`.prettierignore` 又排除了 `*.sol`。建议引入 `prettier-plugin-solidity` 或 `forge fmt`。
- `threshold` 用的是普通存储变量，治理成员固定为 3、阈值固定为 2：可以改成 `constant`/`immutable` 节省 gas，同时明确它不可变。
- `SetEnabled` 不检查目标状态是否已经相同，无效提案也会让 revision 加 1，导致其他提案失效。

---

## 3. 整体质量提升建议（分维度）

### 3.1 合约与协议

1. **应急处置要完整**（对应 P0-3）：
   - 治理版新增 `CompromiseEpoch` 动作：标记 `(institution, epoch, compromisedAfter)`，核验端把“该 epoch 在此时间之后签发的记录”一律判为不通过。这样就不必为每张伪造凭证单独走一次紧急撤销提案。
   - 基础版至少让 admin 可以撤销已停用签发方的记录，或者在文档里明确说明“停用即视为全部存疑”，并由前端执行这一策略。
2. **revision 的语义要收窄**：现在执行 EmergencyRevoke 也会给 `revision` 加 1，让同机构其他待处理的提案（例如“停用”）一起失效。应急时通常要并行发起“停用 + 撤销”，这会迫使治理成员反复重新提案。建议只有改变机构状态的动作才递增 revision。
3. **补齐 Record 字段**：基础版 Record 没有 `revokedAt`，核验方回答不了“某个时间点这张证书是否有效”。v2 重新部署时一并补上。
4. **静态分析与模糊测试**：在 CI 里跑 Slither；用 Foundry/Hardhat 写不变式测试，例如：
   - 任何时刻 `approvals ≤ 3`；
   - 已执行的提案不能再被取消；
   - `keyInstitution[k] != 0` 之后，`k` 永远不能被重新登记。
5. **事件补全**：`Issued` 加上 `validUntil` 和 `keyEpoch`，索引器不必再回查存储。
6. **长期方向**（课程之外）：凭证载荷对齐 W3C VC Data Model / EIP-712 结构化签名，便于和其他系统互通。

### 3.2 测试

- [tests/contract.test.mjs](tests/contract.test.mjs) 和 [tests/upgrade.test.mjs](tests/upgrade.test.mjs) 都是“一个 `test()` 跑完整剧本”，前面一步失败，后面的断言就全被掩盖了。建议按场景拆成 `describe/it`，每个场景使用独立的 fixture（快照/回滚）。
- 补充的**负向用例**：单成员否决（P0-1）、并行提案时 revision 失效、停用后伪造凭证的核验结论（P0-3）、交易超时后的草稿恢复（P0-2）。
- 加覆盖率统计：JS 用 `node --test --experimental-test-coverage` 或 c8，Solidity 用 `solidity-coverage`/`forge coverage`，并在 CI 设门槛。
- `scripts/upgrade-{polish,relaxed,redesign,layout,tech,...}-check.mjs` 是 6 个以上的一次性 UI 检查脚本，每轮改版留下一个。建议合并成一套 `@playwright/test` 用例（复用 fixture、可并行、带 trace），删掉历史脚本。

### 3.3 工程化与仓库结构

当前根目录同时放着源码、课程交付物（docx、zip、结项材料）、模拟研究、演示占位图、`.work/` 草稿和 `audit_source/`。建议整理成：

```
proofpass/
├─ contracts/            # Solidity 源码 + 测试
├─ apps/
│  ├─ shared/            # protocol / rpc / transaction / 钱包发现 / UI 公共件
│  ├─ verify/ (原 chain)  # 基础版
│  ├─ workspace/ (原 upgrade)
│  └─ offline/           # 离线教学页
├─ scripts/              # 部署、核验、证据工具
├─ tests/                # node:test + playwright
├─ docs/                 # README 以外的设计、安全、部署文档
├─ evidence/             # 保持只读 + manifest
└─ course/               # 课程交付物、模拟研究、docx（或单独仓库 / Release 附件）
```

- **不要手工压缩源码**：[chain/index.html](chain/index.html) 整页写在约 10 行里，`chain/style.css` 只有 4 行，[upgrade/index.html](upgrade/index.html) 也接近单行，还被排除在 Prettier 之外。源码应保持可读格式，需要压缩时交给构建步骤。
- **生成内容和手写内容要分开**：`scripts/build-evidence-showcase.py` 通过 `NETWORK_INFO_START/END` 标记回写 `upgrade/index.html`，人工改动和生成器容易互相覆盖。改为运行时从 `config.json` 渲染，或生成独立的片段文件。
- **缓存破坏字符串靠手写**（`?v=20261107-product`）：改成构建时自动注入内容哈希。
- **类型安全**：给前端模块加 `// @ts-check` 和 JSDoc 类型，CI 跑 `tsc --noEmit`，仍然不需要构建步骤。
- **根目录的 zip/docx**：`区块链.zip` 目前是未跟踪状态。交付快照放到 GitHub Releases，`.gitignore` 加上 `*.zip`、`*.docx`。

### 3.4 文档

- `STATUS.md` 是大段叙事，同一件事在 README、STATUS 和 P0 验收记录里重复了多次。建议：
  - STATUS 只保留一张“当前状态表”和“未完成清单”；
  - 时间线移到 `CHANGELOG.md`（按版本组织）；
  - 证据索引直接由 `evidence/manifest.json` 生成表格。
- README 增加一张**架构图**和一条“5 分钟上手”路径（`npm ci && npm run upgrade:demo`）。
- 在 SECURITY.md 的已知限制里补充 P0-1、P0-3。修复之前，诚实记录本身就是一种缓解。

---

## 4. 建议路线图

```mermaid
flowchart LR
  A["第 1 周<br/>P0 修复"] --> B["第 2 周<br/>测试与 CI"] --> C["第 3 周<br/>前端重构"] --> D["第 4 周<br/>v2 重新部署"]
  A --- A1["治理取消逻辑 + 批准即执行<br/>草稿持久化<br/>三档核验结论"]
  B --- B1["合并 CI<br/>替换 Ganache<br/>拆分测试 + 覆盖率 + Slither"]
  C --- C1["见前端专项文档"]
  D --- D1["v2 部署 Sepolia<br/>更新 config 与证据<br/>DEPLOYMENTS.md"]
```

> **提示**：v2 合约改动（P0-1、§3.1 的 1～3 项）应该在**同一次重新部署**里完成，避免 Sepolia 上出现 v2、v2.1 多个版本并存，增加证据管理的负担。
