# ProofPass 前端修改建议

> 范围：基础版 [chain/](chain/index.html)、升级工作台 [upgrade/](upgrade/index.html)、离线首页 [ProofPass_跨校证书核验实验室.html](ProofPass_跨校证书核验实验室.html)
> 依据：代码逐行审查，以及本次用 Playwright 实测的桌面端（1440px）和移动端（390px）截图
> 整体审核见 [ProofPass_项目整体审核与质量提升建议.md](ProofPass_项目整体审核与质量提升建议.md)

## 当前界面实测截图

> 实测截图已保存在 `artifacts/test-output/audit-screenshots/`（该目录在 `.gitignore` 中，不污染版本库与 `evidence/`）：

| 视图 | 桌面端（1440px） | 移动端（390px） |
|---|---|---|
| 基础版 `chain/` | ![基础版桌面端](artifacts/test-output/audit-screenshots/shot-chain-desktop.png) | ![基础版移动端](artifacts/test-output/audit-screenshots/shot-chain-mobile.png) |
| 升级工作台：签发与更正 | ![升级工作台：签发与更正](artifacts/test-output/audit-screenshots/shot-upgrade-desktop.png) | ![升级工作台移动端](artifacts/test-output/audit-screenshots/shot-upgrade-mobile.png) |
| 升级工作台：机构管理 | ![升级工作台：机构管理](artifacts/test-output/audit-screenshots/shot-upgrade-gov-desktop.png) | ![升级工作台：机构管理移动端](artifacts/test-output/audit-screenshots/shot-upgrade-gov-mobile.png) |
| 离线首页 | ![离线首页](artifacts/test-output/audit-screenshots/shot-home-desktop.png) | ![离线首页移动端](artifacts/test-output/audit-screenshots/shot-home-mobile.png) |

---

## 1. 必须先改的三件事（数据正确性）

### 1.1 发交易之前先持久化草稿凭证包（防止盐值丢失）

现状：基础版确认成功后才自动下载（[chain/app.js](chain/app.js#L159-L166)）；升级版完全不自动下载，也不持久化（[upgrade/app.js](upgrade/app.js#L435-L441)）。如果等回执超时（120 秒）或页面被关闭，链上已有承诺，但用户手里没有盐，**这张凭证就永久作废**。

```js
// shared/drafts.js（示意）
const KEY = (cfg) => `proofpass:drafts:${cfg.chainId}:${cfg.registryAddress}`;
export function saveDraft(cfg, pkg, txHash = null) {
  const all = JSON.parse(localStorage.getItem(KEY(cfg)) || '{}');
  all[pkg.payload.credentialId] = { pkg, txHash, savedAt: Date.now() };
  localStorage.setItem(KEY(cfg), JSON.stringify(all));
}
export const pendingDrafts = (cfg) =>
  Object.values(JSON.parse(localStorage.getItem(KEY(cfg)) || '{}'));
```

流程改为：

1. 生成草稿；
2. `saveDraft`，并弹出“请先保存草稿文件”（可以一键下载）；
3. 发送交易，拿到 `txHash` 后写回草稿；
4. 确认后标记完成并再次下载；
5. 页面启动时如果 `pendingDrafts` 不为空，顶部显示横幅“你有 1 份待确认凭证”，提供“查询交易 / 下载”。

### 1.2 核验结论改为三档：通过 / 需注意 / 不通过

现状：基础版不查签发方当前状态；升级版取到了 `institutionEnabled`，但没有参与判定（见审核报告 P0-3）。界面上只有“技术核验通过/未通过”两种结论。

| 档位 | 条件 | 展示 |
|---|---|---|
| ✅ 通过 | 内容匹配，记录有效，签发方/机构启用，`keyEpoch` 等于当前 epoch | 绿色 + 勾号图标 + “技术核验通过” |
| ⚠️ 需注意 | 内容匹配、记录有效，但签发方或机构**已停用**，或 `keyEpoch` 落后于当前 epoch | 琥珀色 + 感叹号 + 原因说明 + “建议联系签发机构确认” |
| ❌ 不通过 | 未登记、内容不匹配、已撤销、已被更正、已过期 | 红色 + 叉号 + 具体原因；如果是“已被更正”，直接提供“查看新版本”按钮 |

同时要做到：**不只靠颜色区分**（图标 + 文字），`role="status"` 播报完整结论；学校审批、持有人身份统一作为“链下事项（未验证）”单独列出，不要和技术结论混在一起。

### 1.3 连接失败不应清空已有的核验结果

[chain/app.js](chain/app.js#L108-L122) 里，`run()` 遇到**任何**错误都会调用 `invalidate('操作未完成：…')`。比如核验完成后点“连接钱包”被拒绝，有效的核验结果就被冲掉了。错误提示应该显示在 `#notice` 里，只有和核验相关的操作出错时才让结果失效。

---

## 2. 信息架构：以核验方为先

两类用户的使用频率差别很大：**核验方**（B 校审核员、企业 HR）人数多、不需要钱包、只想知道“这张证书是否可信”；**签发方/治理成员**人数少、需要钱包、操作复杂。现在两个页面都以签发为主体：

- 升级版的“凭证核验”藏在“签发与更正”标签页的右下角，移动端要滚动约 1400px 才能看到（见移动端截图）。
- 基础版里，“原签发方撤销”这个危险按钮紧挨着核验方的主按钮“查询最新链上状态”。

建议的结构：

```mermaid
flowchart TD
  Entry["入口：未连接钱包"] --> Verify["① 核验凭证（默认首页）<br/>拖入文件 / 粘贴链接 / 扫码"]
  Entry --> Connect["连接钱包"]
  Connect --> Role{"按链上角色显示"}
  Role -->|"机构当前签发密钥"| Issue["② 签发与更正 · 撤销"]
  Role -->|"治理成员"| Gov["③ 治理：提案列表 / 发起 / 批准 / 执行"]
  Role -->|"普通账户"| Verify
  Verify --> History["版本链：上一版 / 下一版"]
```

- **核验作为默认首页**：未连接钱包时直接进入核验视图；“状态查询”合并进核验页，作为“只有凭证编号时”的备用入口。
- **按角色显示界面**：连接后根据 `governors()`、`institutions().key` 判断角色，不相关的标签页隐藏或标记为“只读”，不要让普通账户看到一排注定失败的按钮。
- **链接核验**：把凭证包做 base64url 编码后放进 URL 的 **fragment**（`#pkg=…`，fragment 不会发送到服务器），签发后生成“分享核验链接 / 二维码”。核验方点开链接就能看到结果，不再需要“下载 JSON → 上传 JSON”。
- **支持拖拽上传**，文件选择框只作为备用。

---

## 3. 基础版（chain/）具体问题

| # | 问题 | 位置 | 修改 |
|---|---|---|---|
| C1 | 顶层 `await fetch('./config.json')` 没有错误处理，加载失败时页面一直停在“正在准备…” | [chain/app.js](chain/app.js#L4-L5) | 复用升级版 [upgrade/bootstrap.js](upgrade/bootstrap.js) 的启动、校验、重试逻辑，抽成公共模块 |
| C2 | 页头背景不能铺满宽屏：`header,main{max-width:1240px}` 把带深色背景的 header 也限制了宽度，两侧露出浅色空白（见桌面端截图） | [chain/style.css](chain/style.css) | 背景放在外层全宽容器上，内层再限制宽度 |
| C3 | 合约地址在移动端从中间断开（`…2624351 / 49`） | `#network` | 地址显示为 `0xdaf9…5149` 加“复制”按钮，完整值放在 `title` 和详情里 |
| C4 | 有效期按 `T23:59:59Z`（UTC）计算，相当于北京时间**次日 07:59:59**；升级版用的是本地时间，两边口径不一致 | [chain/app.js](chain/app.js#L153) | 统一用本地时区，并在标签旁写明时区，例如“有效至（北京时间 23:59）” |
| C5 | 表单预填了“TEST ONLY · …”“学生甲”，容易被直接提交 | [chain/index.html](chain/index.html) | 改为 `placeholder`；如果要保留演示数据，用“填入示例”按钮 |
| C6 | 凭证包信息、核验详情、交易记录都以原始 JSON 显示在 `<pre>` 里 | `showPackage`、`renderReport` | 改为 `<dl>` 结构化字段 + 状态徽章；原始 JSON 收进“技术详情” |
| C7 | 只认 MetaMask：有任何 EIP-6963 钱包广播时，非 MetaMask 钱包都会被拒绝 | [chain/app.js](chain/app.js#L127-L129) | 列出所有已发现的钱包让用户选择（显示 `info.name` 和 `info.icon`） |
| C8 | `run()` 会禁用全页按钮，`button:disabled{cursor:wait}`，但没有加载指示 | [chain/app.js](chain/app.js#L108-L122) | 只禁用相关区域；被点击的按钮显示 spinner 和“处理中…” |
| C9 | 结果 60 秒后静默失效 | [chain/app.js](chain/app.js#L238-L240) | 显示倒计时“结果将在 45 秒后过期”，过期后提供“一键重新查询” |
| C10 | 撤销操作没有二次确认 | [chain/app.js](chain/app.js#L198-L205) | 用 `<dialog>` 确认，展示凭证标题和编号，并说明“不可恢复” |

## 4. 升级工作台（upgrade/）具体问题

| # | 问题 | 位置 | 修改 |
|---|---|---|---|
| U1 | `details()` 写入的 `#details` 元素**在 HTML 里不存在**，所有技术详情（交易上下文、报告、错误）被静默丢弃 | [upgrade/app.js](upgrade/app.js#L73-L76) | 补一个可折叠的“技术详情”面板（基础版已有） |
| U2 | 处理提案只能**手动输入编号**，没有提案列表 | [upgrade/index.html](upgrade/index.html) | 从 `proposalCount` 倒序读取最近 N 条，按“待我批准 / 可执行 / 已结束”分组显示，点一下就能载入 |
| U3 | 查看提案也要求连接钱包（`needAccount()`） | [upgrade/app.js](upgrade/app.js#L448) | 未连接时只读展示，`alreadyApproved` 显示为“—” |
| U4 | 按钮叫“否决提案”，实际是 `cancel`（提案人撤回 / 阈值取消），任何账户都能点 | [upgrade/index.html](upgrade/index.html)、[upgrade/app.js](upgrade/app.js#L170) | 改名为“撤回提案”，只对有权限的账户启用（合约修复后同步调整，见审核报告 P0-1） |
| U5 | 提案截止时间写死为 24 小时 | [upgrade/app.js](upgrade/app.js#L479) | 提供 1～7 天选择，并在确认对话框里显示截止时间 |
| U6 | 机构编号是 32 字节十六进制，用户只能复制粘贴；机构名在 Sepolia 上只显示 `机构 0x1234…abcd` | [upgrade/app.js](upgrade/app.js#L302-L307) | 增加本地“机构通讯录”（别名 → 编号，存 localStorage，可导入导出）；或者约定 `keccak256("ProofPass:org:"+名称)`，登记时由名称派生编号 |
| U7 | 状态文本用很长的模板字符串加 `\n` 拼接，配合 `pre-line` 显示 | [upgrade/app.js](upgrade/app.js#L117)、[L453](upgrade/app.js#L453)、[L528](upgrade/app.js#L528) | 抽成 `renderProposal(p)`、`renderRecord(r)`，输出 `<dl>`、徽章和时间轴 |
| U8 | 状态映射在 [upgrade/protocol.js](upgrade/protocol.js#L71-L82) 和 [upgrade/app.js](upgrade/app.js#L515-L526) 里各写了一份 | — | 只保留一个 `recordStatus(record, blockTs)` 函数 |
| U9 | 撤销、紧急撤销、执行都没有确认步骤；撤销原因原文也不保存 | [upgrade/app.js](upgrade/app.js#L572-L590) | `<dialog>` 汇总“将发生什么”；确认后提供“撤销说明”（原因 + 盐）下载 |
| U10 | 签发成功后会调用 `verify()`，如果核验这一步 RPC 失败，整个操作会显示为失败，用户可能误以为签发失败而重发 | [upgrade/app.js](upgrade/app.js#L437-L441) | 签发成功和自动核验分开处理；核验失败只提示“请稍后手动查询” |
| U11 | 未连接时主按钮“登记凭证”仍然高亮，“连接钱包”反而是不显眼的次要按钮 | 截图 | 未连接时，主行动区直接显示“连接钱包”，或者主按钮文案改为“连接钱包后登记” |
| U12 | 移动端草稿预览排在提交按钮**之后**，核验卡片排在最底部 | 移动端截图 | 移动端把预览折叠到提交按钮上方（“预览 ▾”）；核验独立成一个标签页（见 §2） |
| U13 | 错误提示靠正则匹配错误消息（`/部署代码校验|部署回执/`），很脆弱 | [upgrade/app.js](upgrade/app.js#L34-L58) | 适配器抛出带 `code` 的错误对象（如 `STALE_BLOCK`、`WRONG_CHAIN`），合约改用 custom errors，前端按 code 或 selector 映射 |
| U14 | `"当前机构 · 机构信息"` 这个占位文案没有信息量 | 截图 | 未选择时显示“未选择机构”，并给出“选择机构”入口 |

---

## 5. 视觉与设计系统

1. **三套视觉语言要统一**：离线首页和升级版是深色科技风（`#0b1420` + `#59dfd0`），基础版是浅色绿金风（`#f1f5f2` + `#185945` + `#bd8c32`）。用户从首页进入基础版，会像跳到了另一个产品。建议：
   - 抽出 `shared/tokens.css`（颜色、圆角、间距、字号，[upgrade/DESIGN.md](upgrade/DESIGN.md) 里已经定义好），三个页面共用；
   - 同时支持 `prefers-color-scheme` 的浅色和深色主题，而不是每个页面各自固定一种。
2. **CSS 清理**：`upgrade/style.css` 里有 **7 个重复的 `@media(max-width:760px)` 块**，是多轮改版（polish、relaxed、redesign、layout、tech、rounded……）逐层叠加的结果。按组件重新组织，每个断点只写一次。
3. **状态色彩体系**：定义 `--ok`、`--warn`、`--bad`、`--info` 四组语义色（前景、背景、边框），用于核验结论、交易状态和提案状态；不要再用 `.bad` 这种单一开关类。
4. **禁用态要更容易辨认**：升级版里禁用按钮和次要按钮看起来几乎一样（见截图中的“下载凭证文件 / 查询凭证状态”）。建议禁用态降低不透明度并去掉边框，同时用 `title` 或旁边的提示说明**为什么**禁用（例如“先导入凭证”）。
5. **装饰元素**：升级版右上角的线框立方体（`intro-mark`）没有实际信息，移动端还占用了首屏空间，可以去掉。首屏应该留给当前状态（网络是否正常、钱包是否连接、待确认交易）。
6. **网络健康指示**：现在页头的“Sepolia 测试网”绿点是静态的。改为真实探测：RPC 可达且区块新鲜显示绿色，区块过旧或 RPC 超时显示琥珀色或红色，并显示最新区块号。

## 6. 无障碍补充

已有基础做得不错（skip-link、tablist 键盘操作、`aria-live`、错误时自动聚焦、减少动效）。还可以补：

- 侧栏用 `role="tablist"` 不太合适，它其实是页面导航：改为 `<nav>` + `aria-current="page"`，或者保留 tab 语义但让 `aria-controls` 指向的面板带上 `tabindex="0"`。
- 基础版 4 个小于 32px 的可点击目标（实测）：最小触控尺寸调到 44×44。
- 用 `<pre>` 显示的 JSON 对读屏器不友好：结构化之后再提供“复制 JSON”。
- 对比度：升级版 `--muted:#a2b4c9` 放在 `--surface:#132131` 上大约 7:1，没问题；但禁用文字 `#8295aa` 放在 `#182839` 上大约 4.3:1，12px 小字低于 AA 标准，建议核查。
- `<dialog>` 确认框要管理焦点（打开时聚焦到取消按钮，关闭时把焦点还给触发按钮）。

## 7. 代码架构重构

现状：`upgrade/app.js` 有 738 行，全局可变状态、事件绑定、渲染和业务逻辑写在一起；`run()`、`download()`、钱包发现、错误映射在两个前端里各写一份；`chain/protocol.js` 和 `upgrade/protocol.js` 的 `commitment` 逻辑基本重复。

**建议保持“无构建、零运行时依赖”的原则**，只做模块化：

```
apps/shared/
  protocol/canonical.js   commitment.js   status.js     # 一份状态映射
  chain/rpc.js  deployment.js  transaction.js  errors.js # 带 code 的错误
  wallet/discovery.js     # EIP-6963 多钱包选择
  ui/run.js  dialog.js  toast.js  copy.js  format.js     # 地址缩写、时间、时区
  drafts.js  addressbook.js
  tokens.css  components.css
apps/workspace/
  state.js                # 单一状态对象 + subscribe
  views/verify.js  issue.js  governance.js  history.js
  main.js                 # 只负责组装
```

- **状态管理**：用一个很小的 `createStore()`（`getState`、`setState`、`subscribe`）替代分散的 `let pkg, report, reviewed, history…`，`invalidate*` 系列函数也就不需要了。
- **类型**：每个文件开头加 `// @ts-check`，用 JSDoc 定义 `Package`、`Record`、`Proposal`、`Snapshot` 类型，CI 跑 `tsc --noEmit --allowJs --checkJs`。
- **HTML/CSS 恢复为可读格式**，从 `.prettierignore` 中移除；离线首页的内联脚本拆成独立的 `.js` 文件（发布时可以再内联回去，保留“双击即用”）。
- **CSP**：静态站点加 `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' https://ethereum-sepolia.publicnode.com; img-src 'self' data:; style-src 'self'">`。注意需要先把 `upgrade/index.html` 里的内联 `<style>` 移到 CSS 文件里。
- **文案**：把中文字符串集中到 `messages.zh.js`，便于统一措辞（现在同一概念有“凭证包 / 凭证文件 / 凭证 JSON”三种叫法），以后也方便加英文版。
- **测试**：渲染函数做成纯函数（输入状态，输出 DOM 片段）后，可以直接用 node:test + linkedom 做单元测试；端到端测试合并到 `@playwright/test`，替换 6 个以上一次性的 `upgrade-*-check.mjs`。

---

## 8. 修改清单（按优先级）

| 优先级 | 事项 | 估时 |
|---|---|---|
| 🔴 P0 | 1.1 草稿持久化与恢复横幅（两个前端都做） | 0.5 天 |
| 🔴 P0 | 1.2 三档核验结论，基础版补查 `issuers()` | 0.5 天 |
| 🔴 P0 | 1.3 / U10 错误不再冲掉核验结果；签发成功与自动核验分开 | 0.25 天 |
| 🔴 P0 | U1 补上技术详情面板 | 0.25 天 |
| 🟠 P1 | §2 核验作为默认首页 + 按角色显示界面 + 链接/二维码核验 | 1.5 天 |
| 🟠 P1 | U2/U3/U4/U5 提案列表、只读查看、撤回语义、截止时间 | 1 天 |
| 🟠 P1 | C1 统一启动逻辑；C7 多钱包选择；C10/U9 危险操作确认框 | 1 天 |
| 🟠 P1 | §5.1/5.2 共享设计令牌，统一三端视觉，清理 CSS | 1.5 天 |
| 🟡 P2 | §7 模块化重构 + `@ts-check` + CSP + 文案集中 | 2～3 天 |
| 🟡 P2 | C2～C6、C8、C9、U6～U8、U11～U14 细节打磨，§6 无障碍补充 | 1.5 天 |

> **说明**：建议先做 P0 的四项。它们只改动少量现有代码，不依赖重构，并且直接关系到“凭证会不会丢、结论会不会错”。重构（§7）可以和 P1 的信息架构调整合并成一轮进行，避免改两遍。
