# 合约版本与部署状态

本文件是合约源码版本与公共测试网部署的唯一对照表。**源码版本不要求等于已部署版本**：
前端用 `chain/config.json`、`upgrade/config.json` 里的 `runtimeCodeHash` 固定已部署字节码，
改源码不会改动链上合约，也不会自动改动本地配置。

## 当前部署（Sepolia，chainId 11155111）

2026-12-03，两笔部署交易均已成功入块，并于北京时间 19:14 复核为 `finalized`。PublicNode 和 Tenderly 核对了创建输入、规范区块、完整运行时代码和初始权限。当前工作区的两个前端配置使用以下地址。

| 版本 | 合约 | 地址 | 部署交易 | 运行时代码哈希 | 部署区块 |
|---|---|---|---|---|---|
| v3 | `ProofPassRegistry` | `0x8ca280ad655bd969fb81c7b1ef1f94028c1eb7cd` | `0x3ffd880806c3d132c84c059484a586ecb0aef1df63e13f53c5ab89d9f2de566a` | `0xbf2995cd3eb55d1752e601ac2e12eb68dea0e997c90f053ce9f7d1daabe2129e` | 12262348 |
| v3 | `ProofPassGoverned` | `0xa4381a4ab488a358474211fdc74010c644dba371` | `0x08e37a0a50d12db4b6fcc99bbff9436450f7f220413e9f15250851600908b7cc` | `0x920df9e71b53543c4ce595d55fc9370bf6ece1e6ed9153cd443f2f086361f429` | 12262351 |

基础版管理员为原部署账户。治理版沿用原三个治理成员，阈值为 2，部署时提案数为 0。2026-12-03，专用测试签发账户 `0xe10ee3abc968b97d93433e716c4622cb403ac751` 获得基础版授权，并通过治理版提案 #1 完成机构准入。第二票在同一笔交易中批准并执行提案，机构已启用，密钥版本为 1。见 [链上验收证据](../evidence/sepolia-v3-business-acceptance.json)。凭证绑定签发时的合约地址，历史凭证使用 v1 核验入口。

证据见 [链上最终性复核](../evidence/sepolia-v3-finality-confirmed.json)、[双 RPC 部署核验](../evidence/sepolia-v3-cross-check.json)、[基础版部署回执](../evidence/sepolia-deployment-recheck-2026-12-03T09-50-24-685Z.json) 和 [治理版部署回执](../evidence/upgrade-sepolia-deployment-recheck-2026-12-03T09-50-26-271Z.json)。

## 历史部署（Sepolia v1）

| 版本 | 合约 | 地址 | 部署交易 | 运行时代码哈希 | 部署区块 |
|---|---|---|---|---|---|
| v1 | `ProofPassRegistry` | `0xdaf9d8f06bc5895a79a4cdae66ec3ea262435149` | `0x31295221993f326284ec0d5f16c7cc5978fddbc831a6a648897e2d6169677473` | `0xe78d184febd310ae8838745377afc6f537cb982cca3b983d0e66578edbdb665c` | 12062149 |
| v1 | `ProofPassGoverned` | `0x623b2e6a55003da0aa144ef0ec53547af3f61410` | `0x069e1a31d7ffd37aaaa17e079c120633c7eab8bb7d1bb0a30983a51e12d72bb7` | `0x290a4d7de547f18edd9876758adfcf27834a9808a258386f4fa2f75c427f9591` | 12081167 |

历史凭证与验收证据继续对应上述 v1 地址。可从本地提交 `a4c6134` 运行 v1 配置下的核验入口。

复核 v1 部署（只读，默认 dry-run，不写文件）：

```sh
node scripts/verify-deployment.mjs https://ethereum-sepolia.publicnode.com \
  0xdaf9d8f06bc5895a79a4cdae66ec3ea262435149 \
  0x31295221993f326284ec0d5f16c7cc5978fddbc831a6a648897e2d6169677473 \
  --artifact deployment/sepolia-registry/ProofPassRegistry.deployed.json

node scripts/verify-upgrade-deployment.mjs https://ethereum-sepolia.publicnode.com \
  0x623b2e6a55003da0aa144ef0ec53547af3f61410 \
  0x069e1a31d7ffd37aaaa17e079c120633c7eab8bb7d1bb0a30983a51e12d72bb7 \
  deployment/upgrade-sepolia/governors.json 2 0xcdf9996213efdfc6014f9ab4c3554cd4e6e398ac \
  --artifact deployment/upgrade-sepolia/artifact.json
```

历史部署复核用默认只读模式。

## v3 已部署功能（2026-12-03）

| 合约 | v3 变更 |
| --- | --- |
| `ProofPassRegistry` | 保留两阶段管理员转移和有效期限制。管理员可撤销停用签发地址下的指定凭证，`revokedAt` 可读取撤销时间 |
| `ProofPassGoverned` | 提案人可在获得第二票前撤回；第二位成员可批准并原子执行。按登记时间和密钥版本界定失陷影响；单证紧急撤销与机构启停提案可并行 |

当前 ABI 保留 v1 原有的方法、返回值和事件。两个配置中的版本字段启用 v3 能力，运行时代码哈希绑定到当前部署。

## 文件对应

- v1 源码与产物（冻结，勿改）：`deployment/sepolia-registry/`（基础版）、`deployment/upgrade-sepolia/`（升级版）。
- 当前源码编译产物：`artifacts/`、`chain/abi.json`、`upgrade/abi.json`。
- 证据哈希清单：`evidence/manifest.json`（`npm run evidence:verify` 校验）。

## 课程四例技术复核（2026-12-12）

当日本地基线提交为 `fc1ec06`，治理合约 v3 保持上述 Sepolia 地址。四份测试包使用凭证格式 v3。北京时间 19:12，最新版候选工作台在 Chromium 无钱包重新导入四例，分别查询区块 12321949 和 12321950。报告与版本关联见[四例导出](../evidence/sepolia-v3-four-case-2026-12-12.json)。报告中的前端实现为本地候选代码。
