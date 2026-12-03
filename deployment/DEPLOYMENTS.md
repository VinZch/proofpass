# 合约版本与部署状态

本文件是合约源码版本与公共测试网部署的唯一对照表。**源码版本不要求等于已部署版本**：
前端用 `chain/config.json`、`upgrade/config.json` 里的 `runtimeCodeHash` 固定已部署字节码，
改源码不会改动链上合约，也不会自动改动本地配置。

## 已部署（Sepolia，chainId 11155111）

| 版本 | 合约 | 地址 | 部署交易 | 运行时代码哈希 | 部署区块 |
|---|---|---|---|---|---|
| v1 | `ProofPassRegistry` | `0xdaf9d8f06bc5895a79a4cdae66ec3ea262435149` | `0x31295221993f326284ec0d5f16c7cc5978fddbc831a6a648897e2d6169677473` | `0xe78d184febd310ae8838745377afc6f537cb982cca3b983d0e66578edbdb665c` | 12062149 |
| v1 | `ProofPassGoverned` | `0x623b2e6a55003da0aa144ef0ec53547af3f61410` | `0x069e1a31d7ffd37aaaa17e079c120633c7eab8bb7d1bb0a30983a51e12d72bb7` | `0x290a4d7de547f18edd9876758adfcf27834a9808a258386f4fa2f75c427f9591` | 12081167 |

`chain/config.json`、`upgrade/config.json` 以及 `evidence/` 中的公共测试网证据仍对应上述 v1 部署。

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

确认无误后加 `--write` 才会更新配置并登记新证据；历史证据不会被覆盖。

## v3 候选源码（2026-12-03）

| 合约 | 候选版变更 |
| --- | --- |
| `ProofPassRegistry` | 保留两阶段管理员转移和有效期限制。管理员可撤销停用签发地址下的指定凭证，`revokedAt` 可读取撤销时间 |
| `ProofPassGoverned` | 提案人可在获得第二票前撤回；第二位成员可批准并原子执行。按登记时间和密钥版本界定失陷影响；单证紧急撤销与机构启停提案可并行 |

当前 ABI 保留 v1 的原有方法、返回值和事件。新增操作由受冻结运行时代码哈希约束的配置版本开启。公共工作台在 v1 上读取历史提案，并隐藏候选版本专用操作。旧证据与配置仍对应上表部署。

新部署后，按 README 的部署步骤核对运行时代码、治理构造参数、交易与区块；校验得到一致结果后，用相应脚本的 `--write` 保存配置和证据。每张旧凭证继续使用原合约地址核验。

## 文件对应

- v1 源码与产物（冻结，勿改）：`deployment/sepolia-registry/`（基础版）、`deployment/upgrade-sepolia/`（升级版）。
- 当前源码编译产物：`artifacts/`、`chain/abi.json`、`upgrade/abi.json`。
- 证据哈希清单：`evidence/manifest.json`（`npm run evidence:verify` 校验）。
