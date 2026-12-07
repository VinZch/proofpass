import { GovernedAdapter } from './adapter.js';
import { ZERO, validatePackage, commitment, verifyPackage, recordStatus } from './protocol.js';
import {
  acceptHolderPresentation,
  createHolderChallenge,
  holderSigningPayload,
  verifyHolderSignature,
} from './presentation.js';
import { random32, is32, isAddress } from '../chain/protocol.js';
import { credentialDrafts, recoverDraft } from '../shared/drafts.js';
import {
  confirmAction,
  credentialDrop,
  downloadJson,
  fields,
  renderDrafts,
  renderVerdict,
  walletDiscovery,
} from '../shared/ui.js';
import { packageFromLink, requireSameWorkspace, sharePackage } from '../shared/share.js';
import { saltedHash } from '../shared/commitment.js';
import { orgAddressBook } from '../shared/addressbook.js';
const $ = (id) => document.getElementById(id),
  json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x), 2);
const ACTIONS = ['登记新机构', '更换签发钱包', '启用 / 停用', '紧急撤销', '标记签发密钥失陷'];
const [config, abi] = window.proofPassStartup
  ? [window.proofPassStartup.config, window.proofPassStartup.abi]
  : await Promise.all(
      ['config.json', 'abi.json'].map((u) =>
        fetch(u, { signal: AbortSignal.timeout(15000), cache: 'no-store' }).then((r) => {
          if (!r.ok) throw new Error(u + ' 配置加载失败');
          return r.json();
        }),
      ),
    );
const local = config.mode === 'local-evm';
$('network-name').textContent = local ? '本机测试链' : 'Sepolia 测试网';
$('network-chain').textContent = String(config.chainId);
$('network-address').textContent = config.registryAddress;
$('network-explorer').hidden = local;
if (!local)
  $('network-explorer').href = 'https://sepolia.etherscan.io/address/' + config.registryAddress;
let account = '',
  pkg = null,
  report = null,
  reviewed = null,
  history = null,
  busy = false,
  timer,
  generation = 0;
const selectWallet = local ? null : walletDiscovery();
const observedWallets = new WeakSet();
const drafts = credentialDrafts(config, validatePackage);
const addressBook = orgAddressBook(config);
let wallet;
let role = '';
let expiresAt = 0;
const transactionStorageKey = `proofpass:v3:transaction:${config.chainId}:${config.registryAddress?.toLowerCase() || 'undeployed'}`;
let transaction = null;
function userMessage(error) {
  const message = String(error.shortMessage || error.message || '');
  const known = {
    WRONG_CHAIN: '网络不匹配，请将钱包切换到 Sepolia 后重新连接。',
    DEPLOYMENT_CHECK: '暂时无法确认合约信息，请稍后重试。',
    STALE_BLOCK: '无法取得足够新的区块，请稍后重查。',
    REORG: '链上区块正在更新，请稍后重查。',
    RPC_DISAGREEMENT: '两个 RPC 返回的链上状态不一致，请稍后重查。',
    RPC_WITNESS: '第二个 RPC 暂不可用，请稍后重查。',
    UNDEPLOYED: '工作台尚未配置已验证部署。',
    NotGovernor: '该操作需要治理成员账户。',
    NotActiveIssuer: '该操作需要机构当前启用的签发钱包。',
    InvalidExpiry: '有效期须晚于当前时间，且不超过十年。',
    DuplicateCredential: '凭证编号已登记，请先查询原凭证。',
    InvalidWithdrawal: '仅提案人可在第二票批准之前撤回。',
  };
  if (Object.hasOwn(known, error.code)) return known[error.code];
  if (error.code === 4001 || error.code === 'ACTION_REJECTED') return '已取消钱包请求。';
  if (error.code === 'INVALID_PACKAGE_JSON') return '凭证文件无法读取，请选择完整的 JSON 文件。';
  if (error instanceof SyntaxError) return '服务返回的信息暂时无法读取，请稍后重试。';
  if (error.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(message))
    return 'Sepolia 测试币余额不足，请补充后再试。';
  if (error.code === -32002 || /already processing|request already pending/i.test(message))
    return '钱包中已有待处理请求，请先打开钱包完成或取消该请求。';
  if (error.code === 'CALL_EXCEPTION') return '操作未能执行，请检查账户权限和凭证当前状态。';
  if (error.code === 'INVALID_ARGUMENT')
    return '填写的信息格式有误，请检查编号、钱包地址和有效期。';
  if (/钱包 \/ RPC 网络错误|仅允许 Sepolia/.test(message))
    return '网络不匹配，请将钱包切换到 Sepolia 后重新连接。';
  if (/部署代码校验|部署回执|部署区块/.test(message)) return '暂时无法确认合约信息，请稍后重试。';
  if (/交易回执|交易区块/.test(message)) return '暂时无法确认交易结果，请稍后重新查询交易。';
  if (/区块过旧|时间异常|区块重组/.test(message)) return '暂时无法获取最新状态，请稍后重新查询。';
  if (/未检测到测试网钱包/.test(message)) return '未找到钱包，请安装并解锁 MetaMask 后重试。';
  if (/尚未配置已验证部署/.test(message)) return '工作台暂未开放，请稍后再试。';
  if (/已有写入进行中/.test(message)) return '上一笔交易正在处理中，请等待结果后再操作。';
  if (/等待超时/.test(message)) return '交易确认时间较长，请重新查询交易，不要重复提交。';
  if (/RPC|fetch|offline|timeout|network|超时/i.test(message))
    return '网络连接暂不可用，请检查网络后重试。';
  return /[\u4e00-\u9fff]/.test(message) ? message.slice(0, 220) : '操作未完成，请稍后重试。';
}
const transactionLabel = (state) =>
  ({
    已入块成功: '交易成功',
    已入块失败: '交易执行失败',
    已入块执行失败: '交易执行失败',
    待打包: '等待网络确认',
    已广播: '交易已提交',
    待钱包批准: '请在钱包中确认',
    用户拒绝: '已取消钱包请求',
  })[state] || state;
const notify = (msg, error = false) => {
  $('status').textContent = msg;
  $('status').classList.toggle('error', error);
};
const details = (data) => {
  const target = $('details');
  if (target) target.textContent = json(data);
};
function invalidField(id, message) {
  $(id).setAttribute('aria-invalid', 'true');
  throw new Error(message);
}
const required = (id) => {
  const s = $(id).value.trim();
  if (!s) invalidField(id, '请填写：' + document.querySelector(`label[for="${id}"]`).textContent);
  return s;
};
const institution = () => {
  const v = required('institution').toLowerCase();
  if (!is32(v)) invalidField('institution', '机构编号格式有误，请粘贴以 0x 开头的完整编号。');
  return v;
};
async function reasonPackage(text, target, kind) {
  const salt = random32();
  const reasonHash = await saltedHash('', salt, text);
  return {
    version: 1,
    chainId: config.chainId,
    registryAddress: config.registryAddress,
    kind,
    ...target,
    reason: text,
    salt,
    reasonHash,
  };
}
function saveReason(reason) {
  downloadJson('ProofPass-reason-' + reason.reasonHash.slice(2, 12) + '.json', reason);
}
function fileName(value, draft = false) {
  return `ProofPass-v${value.payload.schemaVersion}-${value.payload.credentialId.slice(2, 10)}${draft ? '-draft.json' : '.json'}`;
}
function refreshDrafts() {
  renderDrafts(
    $('drafts'),
    drafts,
    (value) => downloadJson(fileName(value, !value.receipt), value),
    (entry) =>
      run(async () => {
        const result = await recoverDraft(entry, drafts, adapter, (value) =>
          verifyPackage(value, adapter, config),
        );
        setPackage(result.pkg);
        activateTab($('tab-history'));
        refreshDrafts();
        notify(result.message);
      }),
  );
}
function institutionLabel(id) {
  try {
    const entry = addressBook.read().find((item) => item.id === id);
    if (entry) return entry.name;
  } catch {}
  if (local && id === config.demo.orgA) return '测试机构 A';
  if (local && id === config.demo.orgB) return '测试机构 B';
  return id ? '机构 ' + id.slice(0, 8) + '…' + id.slice(-4) : '未选择机构';
}
function renderAddressBook() {
  const options = [...$('orgs').querySelectorAll('[data-addressbook]')];
  for (const option of options) option.remove();
  for (const { id, name } of addressBook.read()) {
    const option = new Option(name, id);
    option.setAttribute('data-addressbook', '');
    $('orgs').append(option);
  }
}
function invalidateReport() {
  clearTimeout(timer);
  report = null;
  expiresAt = 0;
  $('result-age').textContent = '';
  delete $('verdict').dataset.verdict;
  $('report').disabled = true;
  $('verdict').textContent = '当前结论待重新查询。';
  $('holder-proof-status').textContent = '';
}
function invalidateHistory(message = '机构或凭证编号已变化，请重新查询。') {
  history = null;
  $('history-result').textContent = message;
}
function invalidateProposal(message = '请重新查看提案详情。') {
  reviewed = null;
  $('proposal-summary').textContent = message;
}
function assertCurrent(token) {
  if (token !== generation) throw new Error('操作期间账户或网络已变化，请重新连接或查询');
}
function renderTransaction() {
  $('transaction-panel').hidden = !transaction;
  if (!transaction) return;
  const confirmed = transaction.state === '已入块成功' || transaction.confirmed === true;
  $('transaction-hash').textContent = transaction.transactionHash;
  $('transaction-status').textContent =
    `${transactionLabel(transaction.state)} · ${local ? '本机网络' : 'Sepolia'}${transaction.blockNumber ? ' · 区块 ' + transaction.blockNumber : ''}\n${confirmed ? (transaction.receiptStatus === '0x0' ? '该笔执行失败，可查看交易详情。' : transaction.finality === '已达 finalized 区块' ? '网络已完成最终确认。' : '交易已完成，网络最终确认状态暂未确认。') : '交易已提交，结果尚未确认。请先查询交易，不要重复提交。'}`;
  $('transaction-link').hidden = local;
  if (!local)
    $('transaction-link').href = 'https://sepolia.etherscan.io/tx/' + transaction.transactionHash;
}
function trackTransaction(entry) {
  if (!is32(entry.transactionHash)) return;
  const previous = transaction?.transactionHash === entry.transactionHash ? transaction : {};
  const confirmed = entry.confirmed === true || entry.state === '已入块成功';
  transaction = {
    ...previous,
    transactionHash: entry.transactionHash,
    from: entry.from ?? previous.from ?? account,
    chainId: config.chainId,
    registryAddress: config.registryAddress,
    state: entry.state,
    blockNumber: confirmed ? entry.blockNumber : undefined,
    blockHash: confirmed ? entry.blockHash : undefined,
    receiptStatus: confirmed ? entry.receiptStatus : undefined,
    outerTo: confirmed ? entry.outerTo : undefined,
    wrapped: confirmed ? entry.wrapped : undefined,
    confirmed,
    finality: confirmed ? entry.finality : undefined,
    queriedAt: entry.queriedAt ?? new Date().toISOString(),
  };
  try {
    sessionStorage.setItem(transactionStorageKey, json(transaction));
  } catch {}
  renderTransaction();
}
try {
  const saved = JSON.parse(sessionStorage.getItem(transactionStorageKey) || 'null');
  if (
    saved &&
    is32(saved.transactionHash) &&
    isAddress(saved.from?.toLowerCase()) &&
    saved.chainId === config.chainId &&
    saved.registryAddress === config.registryAddress
  ) {
    // A restored record is historical, even if the last query succeeded.
    transaction = { ...saved, state: '已恢复历史交易，待重新查询', confirmed: false };
    renderTransaction();
  }
} catch {}
function permissions() {
  if (busy) return;
  for (const id of ['download', 'verify', 'share']) {
    $(id).disabled = !pkg;
    $(id).title = pkg ? '' : '请先导入或签发凭证';
  }
  $('holder-proof').hidden = pkg?.payload.schemaVersion !== 4;
  const governor = Boolean(account && role.includes('治理成员'));
  const issuer = Boolean(account && role.includes('签发方'));
  $('governance-fields').hidden = !governor;
  $('governance-access').hidden = governor;
  $('issuer-controls').hidden = !!account && !issuer;
  $('revoke-section').hidden = !issuer;
  $('revoke').disabled = !issuer || !pkg;
  $('issue').disabled = !issuer;
  $('issue').textContent = !issuer
    ? '连接签发钱包后登记'
    : $('operation').value === 'correct'
      ? '提交更正'
      : '登记凭证';
  $('issue').title = issuer ? '' : '需要机构当前的签发钱包';
  $('propose').disabled = !governor;
  $('approve').textContent = adapter.atomicGovernance ? '批准并执行' : '批准提案';
  const actionable =
    reviewed &&
    (reviewed.pending ??
      (!reviewed.executed &&
        !reviewed.cancelled &&
        !reviewed.stale &&
        reviewed.deadline * 1000 > Date.now()));
  $('approve').disabled = !governor || !actionable || reviewed.alreadyApproved;
  $('execute').disabled = !governor || !actionable || reviewed.approvals < reviewed.threshold;
  $('cancel').disabled = !governor || !actionable || !reviewed.canWithdraw;
  $('withdraw-help').textContent = adapter.atomicGovernance
    ? '第二票批准前，提案人可撤回。'
    : '历史部署仅提供批准和执行入口。';
  $('report').disabled = !report;
  $('check-transaction').disabled = !transaction;
  for (const id of ['previous', 'next'])
    $(id).disabled =
      !history || history.record[id === 'previous' ? 'previousId' : 'replacedBy'] === ZERO;
}
async function run(work) {
  if (busy) return;
  busy = true;
  $('working').hidden = false;
  const controls = [...document.querySelectorAll('button,input,select,textarea')],
    states = controls.map((el) => el.disabled),
    trigger = document.activeElement;
  controls.forEach((el) => (el.disabled = true));
  let failed = false;
  try {
    await work();
  } catch (e) {
    failed = true;
    let message = userMessage(e);
    if (local && (e.code === 'STALE_BLOCK' || e.message?.includes('区块过旧')))
      message = '本机网络闲置过久，请重启本机服务。重启将清空临时数据，原凭证文件不能用于新部署。';
    if (e.transactionHash)
      trackTransaction({
        ...e,
        state: e.confirmed && e.receiptStatus === '0x0' ? '已入块失败' : '交易状态未确认',
      });
    notify(message, true);
    details({
      error: e.message,
      ...(e.transactionHash
        ? { transactionHash: e.transactionHash, from: e.from, phase: e.phase }
        : {}),
    });
  } finally {
    controls.forEach((el, i) => (el.disabled = states[i]));
    busy = false;
    $('working').hidden = true;
    permissions();
    const invalid = failed && document.querySelector('[aria-invalid="true"]');
    if (invalid) {
      for (let parent = invalid.parentElement; parent; parent = parent.parentElement)
        if (parent.tagName === 'DETAILS') parent.open = true;
      invalid.focus();
    } else if (
      document.activeElement === document.body &&
      trigger?.tagName === 'BUTTON' &&
      !trigger.disabled
    )
      trigger.focus();
  }
}
function changed() {
  ++generation;
  account = '';
  role = '';
  invalidateProposal('账户或网络已变化，请重新连接并读取提案。');
  invalidateHistory('账户或网络已变化，请重新查询。');
  $('role').textContent = '账户或网络已变化，请重新连接';
  $('org-state').textContent = '账户或网络已变化，机构状态待重新查询。';
  notify('账户或网络已变化，请重新连接；只读查询仍可使用。');
  permissions();
}
if (local) {
  if (location.hostname !== '127.0.0.1' || !Array.isArray(config.demo?.accounts))
    throw new Error('本机实验台只能在 127.0.0.1 运行');
  const names = [
    '治理成员 1',
    '治理成员 2',
    '治理成员 3',
    '机构 A · 初始密钥',
    '机构 B · 初始密钥',
    '机构 A · 备用密钥',
    '备用密钥 2',
    '未授权账户',
  ];
  $('operation-context').open = true;
  $('account').hidden = false;
  $('connect').textContent = '连接本机账户';
  config.demo.accounts.forEach((a, i) => {
    const opt = new Option(names[i] + ' / ' + a.slice(0, 8) + '…', a);
    $('account').add(opt);
    $('keys').append(new Option(names[i], a));
  });
  $('account').selectedIndex = 3;
  for (const [name, id] of [
    ['机构 A', config.demo.orgA],
    ['机构 B', config.demo.orgB],
  ])
    $('orgs').append(new Option(name, id));
  $('institution').value = config.demo.orgA;
  wallet = {
    request: async ({ method, params = [] }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts')
        return [$('account').value];
      return adapter.readProvider.request({ method, params });
    },
  };
  $('account').addEventListener('change', () => {
    changed();
    run(connect);
  });
  $('network').textContent = '本机测试链 · 31337';
  $('boundary').hidden = false;
  $('boundary').textContent = '本机演示数据将在重启后清空。';
} else {
  $('network').textContent =
    config.deploymentStatus === 'deployed' ? 'Sepolia 测试网' : 'Sepolia · 尚未部署';
  $('setup').hidden = config.deploymentStatus === 'deployed';
}
const adapter = new GovernedAdapter(config, abi, {
  wallet,
  onProgress: (p) => {
    trackTransaction(p);
    notify(transactionLabel(p.state));
    details(p);
  },
});
async function refresh() {
  const current = institution(),
    token = generation;
  $('org-state').textContent = '正在查询机构状态…';
  try {
    const s = await adapter.snapshot(current);
    assertCurrent(token);
    if (current !== $('institution').value.trim().toLowerCase())
      throw new Error('机构已变化，请重新查询');
    $('institution-name').textContent = institutionLabel(current);
    $('org-state').textContent = s.institution.epoch
      ? `密钥 v${s.institution.epoch} · ${s.institution.enabled ? '启用' : '停用'} · ${s.institution.key}`
      : '机构尚未登记';
    details(s);
    return s;
  } catch (e) {
    $('org-state').textContent = '无法确认当前机构状态，请重新查询。';
    throw e;
  }
}
async function connect() {
  if (!local) {
    wallet = await selectWallet();
    if (!wallet) throw new Error('未找到钱包。可直接导入凭证核验。');
    if (!observedWallets.has(wallet)) {
      observedWallets.add(wallet);
      const selected = wallet;
      for (const event of ['accountsChanged', 'chainChanged', 'disconnect'])
        wallet.on?.(event, () => {
          if (adapter.wallet === selected) changed();
        });
    }
    adapter.wallet = wallet;
  }
  account = '';
  role = '';
  $('role').textContent = '正在连接并核对账户…';
  try {
    const connected = await adapter.connect(),
      token = generation;
    const currentRole = await adapter.role(connected);
    assertCurrent(token);
    account = connected;
    role = currentRole;
    $('role').textContent = account + ' · ' + role;
    notify(local ? '本机账户已连接。' : '钱包已连接');
  } catch (e) {
    account = '';
    $('role').textContent = '连接未完成，请重新连接钱包。';
    throw e;
  }
  if ($('institution').value) await refresh();
}
function needAccount() {
  if (!account) throw new Error('请先连接操作账户');
  return account;
}
function setPackage(value) {
  pkg = value;
  if ($('institution').value.trim().toLowerCase() !== pkg.payload.institution) {
    $('institution').value = pkg.payload.institution;
    $('institution').removeAttribute('aria-invalid');
    $('institution-name').textContent = institutionLabel(pkg.payload.institution);
    $('org-state').textContent = '已切换到凭证所属机构，请查询机构状态。';
    invalidateProposal('机构已切换，请重新查看提案详情。');
  }
  $('package-info').classList.remove('empty');
  invalidateReport();
  invalidateHistory('已导入凭证，请查询最新状态。');
  $('package-info').replaceChildren(
    fields([
      ['证书', pkg.payload.title],
      ['机构', pkg.payload.institution],
      ['凭证编号', pkg.payload.credentialId],
      ['签发账户', pkg.payload.issuer],
      ['密钥版本', pkg.payload.keyEpoch],
      ...(pkg.payload.holderAddress ? [['持有人钱包', pkg.payload.holderAddress]] : []),
      ['登记', pkg.receipt ? '已附交易记录' : '待查询登记状态'],
    ]),
  );
  $('lookup-institution').value = pkg.payload.institution;
  $('history-id').value = pkg.payload.credentialId;
  permissions();
}
async function verify() {
  if (!pkg) throw new Error('请先导入凭证文件。');
  invalidateReport();
  const token = generation;
  const result = await verifyPackage(pkg, adapter, config);
  if (token !== generation) throw new Error('查询期间账户或网络变化，请重查');
  showVerification(result);
  notify('当前凭证状态：' + report.status);
}
function shortId(value) {
  const s = String(value || '');
  return s.length > 18 ? `${s.slice(0, 10)}…${s.slice(-6)}` : s;
}
function buildVerdictChecks(r, currentPkg) {
  const integrityState = r.integrity ? 'pass' : 'fail';
  const statusState = r.status === '有效' ? 'pass' : 'fail';
  const orgState =
    r.status === '签发密钥已失陷'
      ? 'fail'
      : r.institutionEnabled === false ||
          (r.currentEpoch && r.keyEpoch && r.keyEpoch < r.currentEpoch)
        ? 'warning'
        : r.status === '未登记'
          ? 'info'
          : 'pass';
  const orgValue =
    r.status === '签发密钥已失陷'
      ? `密钥失陷 · v${r.keyEpoch}`
      : r.institutionEnabled === false
        ? `已停用 · v${r.keyEpoch}`
        : r.currentEpoch && r.keyEpoch && r.keyEpoch < r.currentEpoch
          ? `旧密钥 · v${r.keyEpoch}/${r.currentEpoch}`
          : r.keyEpoch
            ? `启用 · epoch ${r.keyEpoch}`
            : '—';
  const validUntil = currentPkg?.payload?.validUntil;
  const nowSec = r.query?.blockTimestamp || Math.floor(Date.now() / 1000);
  let expiryState = 'info';
  let expiryValue = '—';
  if (validUntil) {
    const diffDays = Math.ceil((validUntil - nowSec) / 86400);
    if (diffDays <= 0 || r.status === '已过期') {
      expiryState = 'fail';
      expiryValue = '已过期';
    } else if (diffDays <= 30) {
      expiryState = 'warning';
      expiryValue = `剩余 ${diffDays} 天`;
    } else {
      expiryState = 'pass';
      expiryValue = `剩余 ${diffDays} 天`;
    }
  }
  return [
    { label: '内容完整性', value: r.integrity ? '哈希匹配' : '内容不匹配', state: integrityState },
    {
      label: '登记状态',
      value: r.status === '有效' ? '有效 · 未撤销' : r.status,
      state: statusState,
    },
    { label: '签发机构', value: orgValue, state: orgState },
    { label: '有效期', value: expiryValue, state: expiryState },
  ];
}
function buildVersionTimeline(r, currentPkg) {
  const prevId = currentPkg?.payload?.previousId;
  const nextId = r.replacedBy;
  const hasPrev = prevId && prevId !== ZERO;
  const hasNext = nextId && nextId !== ZERO;
  if (!hasPrev && !hasNext) return [];
  const jumpTo = (targetId) => () =>
    run(async () => {
      $('record-lookup').open = true;
      $('lookup-institution').value = r.institution;
      $('history-id').value = targetId;
      await query();
      $('history-result').scrollIntoView?.({ block: 'nearest' });
    });
  const items = [];
  if (hasNext) {
    items.push({
      title: '新版本 · 已替代当前凭证',
      detail: shortId(nextId),
      current: false,
      actionLabel: '查看新版',
      onSelect: jumpTo(nextId),
    });
  }
  items.push({
    title: hasNext ? '当前凭证 · 已被替代' : '当前凭证 · 最新版本',
    detail: `${shortId(currentPkg?.payload?.credentialId || '')} · ${r.status}`,
    current: !hasNext,
  });
  if (hasPrev) {
    items.push({
      title: '上一版本 · 原凭证',
      detail: shortId(prevId),
      current: false,
      actionLabel: '查看旧版',
      onSelect: jumpTo(prevId),
    });
  }
  return items;
}
function showVerification(result) {
  clearTimeout(timer);
  report = result;
  expiresAt = Date.now() + 60000;
  renderVerdict(
    $('verdict'),
    report,
    [
      ['记录', report.status],
      ['内容', report.integrity ? '匹配' : '不匹配'],
      ['密钥版本', report.keyEpoch],
      ['查询区块', report.query.blockNumber],
      ...(report.holderPresentation ? [['持有人出示', report.holderPresentation.state]] : []),
    ],
    report.replacedBy && report.replacedBy !== ZERO
      ? () =>
          run(async () => {
            $('record-lookup').open = true;
            $('lookup-institution').value = report.institution;
            $('history-id').value = report.replacedBy;
            await query();
            $('history-result').scrollIntoView({ block: 'nearest' });
          })
      : null,
    {
      checks: buildVerdictChecks(report, pkg),
      versions: buildVersionTimeline(report, pkg),
    },
  );
  details(report);
  timer = setTimeout(() => {
    invalidateReport();
    $('verdict').textContent = '结果已过期，点击“查询凭证状态”重新核验。';
  }, 60000);
}
async function issue() {
  const actor = needAccount(),
    org = institution(),
    s = await refresh();
  if (!s.institution.enabled || s.institution.key !== actor)
    throw new Error('当前账户无签发权限，请使用该机构当前的签发钱包。');
  const correcting = $('operation').value === 'correct';
  const old = correcting ? required('old-id').toLowerCase() : ZERO;
  if (correcting && !is32(old)) invalidField('old-id', '原凭证编号格式有误，请粘贴完整编号。');
  const until = Math.floor(new Date(required('expires')).getTime() / 1000);
  if (
    !Number.isSafeInteger(until) ||
    until <= Math.max(Math.floor(Date.now() / 1000), s.query.blockTimestamp)
  )
    invalidField('expires', '有效期须晚于当前时间，请重新选择。');
  const holderAddress = $('holder-address').value.trim().toLowerCase();
  if (holderAddress && !isAddress(holderAddress))
    invalidField('holder-address', '持有人钱包地址格式无效。');
  const next = {
    payload: {
      schemaVersion: holderAddress ? 4 : 3,
      chainId: config.chainId,
      registryAddress: config.registryAddress,
      institution: org,
      issuer: actor,
      keyEpoch: s.institution.epoch,
      credentialId: random32(),
      previousId: old,
      title: required('title'),
      holderRef: required('holder'),
      ...(holderAddress ? { holderAddress } : {}),
      validUntil: until,
    },
    salt: random32(),
  };
  const digest = await commitment(next, config);
  const reason = correcting
    ? await reasonPackage(
        required('correction-reason'),
        { institution: org, credentialId: old, replacedBy: next.payload.credentialId },
        'correction',
      )
    : null;
  const args = correcting
    ? [org, old, next.payload.credentialId, digest, until, reason.reasonHash]
    : [org, next.payload.credentialId, digest, until];
  drafts.prepare(next);
  refreshDrafts();
  if (
    !(await confirmAction(
      correcting ? '保存草稿并更正' : '保存草稿并签发',
      '确认后先下载含盐的草稿文件，再请求钱包签名。' +
        (correcting ? '旧版将被新版替代，且会下载更正说明。' : ''),
    ))
  ) {
    notify('草稿已保存，交易尚未发送。');
    return;
  }
  downloadJson(fileName(next, true), next);
  if (reason) saveReason(reason);
  let storageFailed = false;
  try {
    next.receipt = await adapter.send(correcting ? 'correct' : 'issue', args, actor, (entry) => {
      try {
        drafts.progress(next, entry);
        refreshDrafts();
      } catch {
        storageFailed = true;
      }
    });
  } catch (error) {
    if (storageFailed) error.message += '。请保留已下载的草稿。';
    throw error;
  }
  setPackage(next);
  downloadJson(fileName(next), next);
  activateTab($('tab-history'));
  const success = correcting ? '更正成功' : '签发成功';
  try {
    await verify();
    notify(success + '，凭证文件可下载。');
  } catch (error) {
    $('verdict').textContent = '自动核验未完成，请稍后手动查询。';
    details({ receipt: next.receipt, verificationError: error.message });
    notify(success + '。自动核验暂不可用，请稍后手动查询。');
  }
}
function proposalState(p) {
  if (p.executed) return '已执行';
  if (p.cancelled) return '已撤回';
  if (p.stale) return '机构状态已变化，提案失效';
  if (p.deadline * 1000 <= Date.now()) return '已超时';
  return p.approvals >= p.threshold ? '可执行' : '待处理';
}
function proposalTarget(p) {
  if (p.action <= 1) return ['新签发钱包', p.key];
  if (p.action === 2) return ['机构状态', p.enabled ? '启用' : '停用'];
  if (p.action === 3) return ['凭证编号', p.credentialId];
  const packed = BigInt(p.credentialId);
  return [
    '失陷版本与起始时间',
    `v${packed >> 64n} · ${new Date(Number(packed & ((1n << 64n) - 1n)) * 1000).toLocaleString()}`,
  ];
}
function openProposalDrawer() {
  const drawer = $('proposal-drawer');
  const backdrop = $('proposal-drawer-backdrop');
  if (!drawer) return;
  drawer.hidden = false;
  drawer.setAttribute('aria-hidden', 'false');
  if (backdrop) backdrop.hidden = false;
}
function closeProposalDrawer() {
  const drawer = $('proposal-drawer');
  const backdrop = $('proposal-drawer-backdrop');
  if (!drawer) return;
  drawer.hidden = true;
  drawer.setAttribute('aria-hidden', 'true');
  if (backdrop) backdrop.hidden = true;
}
if ($('close-proposal-drawer')) $('close-proposal-drawer').onclick = closeProposalDrawer;
if ($('proposal-drawer-backdrop')) $('proposal-drawer-backdrop').onclick = closeProposalDrawer;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('proposal-drawer') && !$('proposal-drawer').hidden)
    closeProposalDrawer();
});
function proposalTone(state) {
  if (state === '已执行') return 'ok';
  if (state === '可执行' || state === '待处理' || state === '待我批准') return 'warn';
  if (state === '已撤回' || state === '已超时') return 'neutral';
  return 'bad';
}
async function listProposals() {
  const target = $('proposal-list');
  target.textContent = '正在读取最近提案…';
  try {
    const entries = await adapter.recentProposals(account || null);
    if (!entries.length) {
      target.textContent = '暂无提案。';
      return;
    }
    const table = document.createElement('table');
    table.className = 'proposal-table';
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of ['编号', '操作', '机构', '票数', '截止时间', '状态', '']) {
      const th = document.createElement('th');
      th.textContent = col;
      headRow.append(th);
    }
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    for (const p of entries) {
      const rawState = proposalState(p);
      const label =
        rawState === '待处理' && account && !p.alreadyApproved && role.includes('治理成员')
          ? '待我批准'
          : rawState;
      const tr = document.createElement('tr');
      const openThis = () =>
        run(async () => {
          $('proposal-id').value = String(p.id);
          await readProposal();
        });
      tr.onclick = openThis;

      const tdId = document.createElement('td');
      tdId.className = 'mono-cell';
      tdId.textContent = `#${p.id}`;

      const tdAction = document.createElement('td');
      tdAction.textContent = ACTIONS[p.action];

      const tdOrg = document.createElement('td');
      tdOrg.className = 'mono-cell';
      tdOrg.textContent = shortId(p.institution);
      tdOrg.title = p.institution;

      const tdVotes = document.createElement('td');
      tdVotes.className = 'mono-cell';
      tdVotes.textContent = `${p.approvals} / ${p.threshold}`;

      const tdDeadline = document.createElement('td');
      tdDeadline.className = 'mono-cell';
      tdDeadline.textContent = new Date(p.deadline * 1000).toLocaleString();

      const tdState = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `status-pill tone-${proposalTone(label)}`;
      pill.textContent = label;
      tdState.append(pill);

      const tdBtn = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'table-action-btn';
      btn.textContent = '查看';
      btn.onclick = (event) => {
        event.stopPropagation();
        openThis();
      };
      tdBtn.append(btn);

      tr.append(tdId, tdAction, tdOrg, tdVotes, tdDeadline, tdState, tdBtn);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    target.replaceChildren(table);
  } catch (error) {
    target.textContent = '提案列表暂不可用，可输入编号重新查询。';
    throw error;
  }
}
async function readProposal() {
  invalidateProposal('正在读取提案…');
  openProposalDrawer();
  const token = generation;
  try {
    const id = Number(required('proposal-id'));
    const p = await adapter.proposal(id, account || null);
    assertCurrent(token);
    if (id !== Number($('proposal-id').value)) throw new Error('提案编号已变化，请重新读取');
    reviewed = p;
    const title = document.createElement('strong');
    title.textContent = `提案 #${p.id} · ${ACTIONS[p.action]}`;
    $('proposal-summary').replaceChildren(
      title,
      fields([
        ['机构', p.institution],
        proposalTarget(p),
        ['批准', `${p.approvals} / ${p.threshold}`],
        ['当前账户', p.alreadyApproved === null ? '—' : p.alreadyApproved ? '已批准' : '尚未批准'],
        ['截止', new Date(p.deadline * 1000).toLocaleString()],
        ['状态', proposalState(p)],
      ]),
    );
    details(p);
    notify('已加载提案详情，请确认后操作。');
  } catch (e) {
    invalidateProposal('提案读取失败，请重新查询。');
    throw e;
  }
}
async function proposalAction(name) {
  if (!reviewed || reviewed.id !== Number($('proposal-id').value))
    throw new Error('请先查看该提案详情。');
  const actor = needAccount();
  const p = reviewed;
  const action = name === 'approve' && adapter.atomicGovernance ? 'approveAndExecute' : name;
  if (['execute', 'approveAndExecute', 'cancel'].includes(action)) {
    const label = { execute: '执行提案', approveAndExecute: '批准并执行', cancel: '撤回提案' }[
      action
    ];
    const [field, value] = proposalTarget(p);
    if (
      !(await confirmAction(
        label,
        `#${p.id} · ${ACTIONS[p.action]}。机构 ${p.institution} · ${field}：${value}。`,
      ))
    )
      return;
  }
  await adapter.send(action, [p.id], actor);
  const done =
    '提案已' +
    { approve: '批准', execute: '执行', cancel: '撤回', approveAndExecute: '批准并执行' }[action];
  if (action === 'execute' || action === 'approveAndExecute') invalidateReport();
  try {
    await readProposal();
    if ($('institution').value.trim().toLowerCase() === p.institution.toLowerCase())
      await refresh();
    notify(done);
  } catch (error) {
    details({ error: error.message });
    notify(done + '，请稍后刷新提案详情。');
  }
}
async function propose() {
  const actor = needAccount();
  const org = institution();
  const action = Number($('action').value),
    key = action <= 1 ? required('new-key').toLowerCase() : '0x' + '0'.repeat(40),
    enabled = action === 2 && $('enabled').value === 'true';
  let id = action === 3 ? required('emergency-id').toLowerCase() : ZERO;
  if (action <= 1 && !isAddress(key)) invalidField('new-key', '钱包地址格式有误。');
  if (action === 3 && !is32(id)) invalidField('emergency-id', '凭证编号格式有误。');
  const block = await adapter.latestBlock();
  const blockTime = Number(block.timestamp);
  if (action === 4) {
    const epoch = Number(required('epoch-number'));
    const since = Math.floor(Date.parse(required('epoch-since')) / 1000);
    if (!Number.isSafeInteger(epoch) || epoch < 1)
      invalidField('epoch-number', '请填写有效的密钥版本。');
    if (!Number.isSafeInteger(since) || since < 1 || since > blockTime)
      invalidField('epoch-since', '失陷起始时间须早于当前区块时间。');
    id = '0x' + ((BigInt(epoch) << 64n) | BigInt(since)).toString(16).padStart(64, '0');
  }
  const reason = await reasonPackage(
    required('reason'),
    { institution: org, credentialId: id },
    ACTIONS[action],
  );
  const days = Number($('proposal-duration').value);
  if (!Number.isInteger(days) || days < 1 || days > 7)
    throw new Error('提案有效期须为 1 至 7 天。');
  const deadline = blockTime + 86400 * days;
  if (
    !(await confirmAction(
      '发起提案',
      `${ACTIONS[action]} · ${org}。截止 ${new Date(deadline * 1000).toLocaleString()}。确认后下载含盐的变更说明。`,
    ))
  )
    return;
  saveReason(reason);
  const r = await adapter.send(
    'propose',
    [action, org, key, enabled, id, reason.reasonHash, deadline],
    actor,
  );
  const receipt = await adapter.getReceipt(r.transactionHash);
  const registryAddress = config.registryAddress.toLowerCase();
  const event = receipt?.logs
    ?.filter(
      (log) => typeof log?.address === 'string' && log.address.toLowerCase() === registryAddress,
    )
    .map((l) => {
      try {
        return adapter.abi.parseLog(l);
      } catch {
        return null;
      }
    })
    .find((l) => l?.name === 'Proposed');
  if (!event) throw new Error('交易已提交，但暂未获取提案编号，请查看交易详情。');
  $('proposal-id').value = String(event.args.proposalId);
  await readProposal();
  notify('提案已创建，已有 1 票批准。请由另一位治理成员批准。');
}
function lookupInstitution() {
  const value = $('lookup-institution').value.trim().toLowerCase();
  if (!value) return institution();
  if (!is32(value)) invalidField('lookup-institution', '请输入完整机构编号。');
  return value;
}
async function query() {
  invalidateHistory('正在查询凭证状态…');
  const token = generation;
  try {
    const id = required('history-id').toLowerCase(),
      org = lookupInstitution(),
      snapshot = await adapter.snapshot(org, id);
    assertCurrent(token);
    if (org !== lookupInstitution() || id !== $('history-id').value.trim().toLowerCase())
      throw new Error('查询对象已变化，请重新查询');
    history = snapshot;
    const r = history.record;
    const status = recordStatus(r, history.query.blockTimestamp, snapshot.compromisedAfter);
    const date = (seconds) => (seconds ? new Date(seconds * 1000).toLocaleString() : '—');
    $('history-result').replaceChildren(
      fields([
        ['机构', org],
        ['凭证编号', id],
        ['状态', status],
        ['签发账户', r.issuedBy],
        ['密钥版本', r.keyEpoch],
        ['上一版', r.previousId === ZERO ? '—' : r.previousId],
        ['下一版', r.replacedBy === ZERO ? '—' : r.replacedBy],
        ['登记时间', date(r.registeredAt)],
        ['撤销时间', date(r.revokedAt)],
        ['查询区块', history.query.blockNumber],
        ['查询时间', new Date(history.query.at).toLocaleString()],
        ['内容完整性', '导入凭证文件后可核验'],
      ]),
    );
    details(history);
    notify('记录已查询：' + status);
  } catch (e) {
    invalidateHistory('本次查询未完成，无法确认该凭证状态。请检查网络、机构与编号后重试。');
    throw e;
  }
}
$('connect').onclick = () => run(connect);
$('refresh').onclick = () =>
  run(async () => {
    await refresh();
    notify('机构状态已更新');
  });
$('issue').onclick = () => run(issue);
$('verify').onclick = () => run(verify);
const handleFile = (file) =>
  run(async () => {
    pkg = null;
    invalidateReport();
    invalidateHistory('正在导入新的凭证，请稍后查询。');
    $('history-id').value = '';
    $('package-info').classList.add('empty');
    $('package-info').textContent = '正在检查导入文件';
    try {
      if (file.size > 100000) throw new Error('文件超过 100 KB');
      const value = JSON.parse(await file.text());
      validatePackage(value, config);
      setPackage(value);
      $('import').removeAttribute('aria-invalid');
      notify('已导入，尚未查询最新状态');
    } catch (e) {
      if (e instanceof SyntaxError) e.code = 'INVALID_PACKAGE_JSON';
      $('package-info').textContent = '导入失败：' + userMessage(e);
      $('import').setAttribute('aria-invalid', 'true');
      $('import').value = '';
      throw e;
    }
  });
$('import').onchange = () => {
  const file = $('import').files[0];
  if (file) return handleFile(file);
};
const dropBay = $('dropzone-bay') || $('drop-package');
credentialDrop(dropBay, handleFile);
dropBay.addEventListener('dragenter', () => dropBay.classList.add('is-dragging'));
dropBay.addEventListener('dragleave', (event) => {
  if (!dropBay.contains?.(event.relatedTarget)) dropBay.classList.remove('is-dragging');
});
dropBay.addEventListener('drop', () => dropBay.classList.remove('is-dragging'));
$('open-link').onclick = () =>
  run(async () => {
    const value = requireSameWorkspace($('package-link').value.trim());
    validatePackage(value, config);
    setPackage(value);
    await verify();
  });
$('download').onclick = () => pkg && downloadJson(fileName(pkg, !pkg.receipt), pkg);
$('share').onclick = () => pkg && sharePackage(pkg);
$('report').onclick = () =>
  report && downloadJson(`ProofPass-v${pkg.payload.schemaVersion}-report.json`, report);
async function readPresentationFile(id) {
  const file = $(id).files[0];
  if (!file || file.size > 12000) invalidField(id, '请选择小于 12 KB 的 JSON 文件。');
  try {
    return JSON.parse(await file.text());
  } catch {
    invalidField(id, '无法读取挑战或出示 JSON 文件。');
  }
}
$('holder-create-challenge').onclick = () =>
  run(async () => {
    const challenge = await createHolderChallenge(
      pkg,
      adapter,
      config,
      required('holder-audience'),
      required('holder-purpose'),
    );
    downloadJson('ProofPass-holder-challenge.json', challenge);
    $('holder-proof-status').textContent = '挑战已下载，10 分钟内有效。请发给持有人。';
    notify('挑战已生成。');
  });
$('holder-sign').onclick = () =>
  run(async () => {
    const challenge = await readPresentationFile('holder-challenge-file');
    const signingPayload = await holderSigningPayload(pkg, challenge, config);
    const signer = local ? window.ethereum : await selectWallet();
    if (!signer) throw new Error('请连接支持 EIP-712 的持有人钱包。');
    const [address] = await signer.request({ method: 'eth_requestAccounts' });
    if (address?.toLowerCase() !== challenge.holder)
      throw new Error('请切换到凭证绑定的持有人钱包。');
    const chain = await signer.request({ method: 'eth_chainId' });
    if (Number(BigInt(chain)) !== config.chainId)
      throw new Error('请将持有人钱包切换至当前工作台网络。');
    const signature = await signer.request({
      method: 'eth_signTypedData_v4',
      params: [address, JSON.stringify(signingPayload)],
    });
    verifyHolderSignature(signingPayload, signature);
    if (challenge.expiresAt * 1000 <= Date.now()) throw new Error('持有人挑战已过期，请重新生成。');
    downloadJson('ProofPass-holder-presentation.json', { version: 1, challenge, signature });
    $('holder-proof-status').textContent = '出示文件已下载，请发给生成挑战的核验方。';
    notify('持有人签名已完成。');
  });
$('holder-accept').onclick = () =>
  run(async () => {
    const token = generation;
    const credential = pkg;
    const assertCurrentPresentation = () => {
      assertCurrent(token);
      if (pkg !== credential) throw new Error('核验期间已切换凭证，请重新核验。');
    };
    invalidateReport();
    const proof = await readPresentationFile('holder-presentation-file');
    assertCurrentPresentation();
    const result = await acceptHolderPresentation(credential, proof, adapter, config, {
      assertCurrent: assertCurrentPresentation,
    });
    assertCurrentPresentation();
    showVerification(result);
    $('holder-proof-status').textContent = '持有人钱包控制已验证，挑战已使用。';
    notify('持有人出示核验通过。');
  });
$('copy-details').onclick = () =>
  run(async () => {
    await navigator.clipboard.writeText($('details').textContent);
    notify('技术详情已复制。');
  });
$('revoke').onclick = () =>
  run(async () => {
    if (!pkg) throw new Error('请先导入或签发凭证。');
    const actor = needAccount(),
      { institution: org, credentialId, title } = pkg.payload,
      s = await adapter.snapshot(org);
    if (!s.institution.enabled || s.institution.key !== actor)
      throw new Error('请使用该机构当前的签发钱包。');
    const reason = await reasonPackage(
      required('revoke-reason'),
      { institution: org, credentialId },
      'revoke',
    );
    if (
      !(await confirmAction(
        '撤销当前凭证',
        `${title} · ${credentialId}。撤销后不可恢复。确认后先下载撤销说明。`,
      ))
    )
      return;
    saveReason(reason);
    await adapter.send('revoke', [org, credentialId, reason.reasonHash], actor);
    invalidateReport();
    try {
      await verify();
    } catch (error) {
      details({ error: error.message });
    }
    notify('撤销交易已确认。');
  });
$('propose').onclick = () => run(propose);
$('read-proposal').onclick = () => run(readProposal);
$('load-proposals').onclick = () => run(listProposals);
for (const name of ['approve', 'execute', 'cancel'])
  $(name).onclick = () => run(() => proposalAction(name));
$('proposal-id').oninput = () => {
  invalidateProposal('提案编号已变化，请重新读取。');
  permissions();
};
$('institution').oninput = () => {
  $('institution-name').textContent = '机构已变化，待查询';
  invalidateHistory();
  invalidateProposal('机构已切换，请重新查看提案详情。');
  permissions();
  $('org-state').textContent = '机构编号已变化，请重新查询。';
};
$('lookup-institution').oninput = $('history-id').oninput = () => {
  invalidateHistory('凭证编号已变化，请重新查询。');
  permissions();
};
$('query').onclick = () => run(query);
$('check-transaction').onclick = () =>
  run(async () => {
    if (!transaction) throw new Error('暂无可查询的交易。');
    const result = await adapter.checkTransaction(transaction.transactionHash, transaction.from);
    trackTransaction(result);
    details(result);
    notify(
      result.state === '已入块成功'
        ? '交易成功，请刷新凭证状态。'
        : '交易尚未确认，请稍后重新查询，不要重复发送。',
    );
  });
for (const name of ['previous', 'next'])
  $(name).onclick = () =>
    run(async () => {
      if (!history) return;
      $('history-id').value = history.record[name === 'previous' ? 'previousId' : 'replacedBy'];
      await query();
    });
$('operation').onchange = () => {
  const correcting = $('operation').value === 'correct';
  $('correction-fields').hidden = !correcting;
  permissions();
};
$('action').onchange = () => {
  const a = Number($('action').value);
  $('key-fields').hidden = a > 1;
  $('enabled-fields').hidden = a !== 2;
  $('emergency-fields').hidden = a !== 3;
  $('epoch-fields').hidden = a !== 4;
};
const tabs = [...document.querySelectorAll('[data-tab]')];
function activateTab(button) {
  if (!local && ['credentials', 'governance'].includes(button.dataset.tab))
    $('operation-context').open = true;
  document
    .querySelector('.workspace-shell')
    .classList.toggle('evidence-view', button.dataset.tab === 'evidence');
  const tabTitles = {
    credentials: '签发与更正',
    governance: '机构管理',
    history: '核验凭证',
    evidence: '网络信息',
  };
  const title = tabTitles[button.dataset.tab];
  $('page-title').textContent = title;
  if ($('page-heading')) $('page-heading').textContent = title;
  for (const b of tabs) {
    const active = b === button;
    b.classList.toggle('selected', active);
    b.setAttribute('aria-selected', String(active));
    b.tabIndex = active ? 0 : -1;
    $(b.dataset.tab).hidden = !active;
  }
}
for (const button of tabs) {
  button.onclick = () => {
    activateTab(button);
    window.history.replaceState(null, '', '#' + button.dataset.tab);
  };
  button.onkeydown = (e) => {
    if (e.key === 'Tab' && !e.shiftKey && !busy) {
      const first = $(button.dataset.tab).querySelector(
        'input:not([disabled]),select:not([disabled]),button:not([disabled]),textarea:not([disabled]),a[href],summary',
      );
      if (first) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) || busy)
      return;
    e.preventDefault();
    const i = tabs.indexOf(button),
      next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? tabs.length - 1
            : (i + (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1) + tabs.length) %
              tabs.length;
    tabs[next].click();
    tabs[next].focus();
  };
}
function activateHashTab() {
  if (location.hash.startsWith('#pkg=')) {
    activateTab($('tab-history'));
    run(async () => {
      const value = packageFromLink();
      validatePackage(value, config);
      setPackage(value);
      window.history.replaceState(null, '', '#history');
      await verify();
    });
    return;
  }
  const target = tabs.find((b) => '#' + b.dataset.tab === location.hash);
  activateTab(target || $('tab-history'));
}
window.addEventListener('hashchange', activateHashTab);
activateHashTab();
for (const field of document.querySelectorAll('input,textarea,select'))
  field.addEventListener('input', () => field.removeAttribute('aria-invalid'));

const d = new Date(Date.now() + 365 * 86400000);
d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
$('expires').value = d.toISOString().slice(0, 16);
function updatePreview() {
  $('preview-title').textContent = $('title').value.trim() || '待填写证书标题';
  $('preview-holder').textContent = $('holder').value.trim() || '待填写';
  const value = $('expires').value,
    date = new Date(value);
  $('preview-expiry').textContent =
    value && !Number.isNaN(date.getTime())
      ? date.toLocaleString('zh-CN', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '待填写';
}
for (const id of ['title', 'holder', 'expires']) $(id).addEventListener('input', updatePreview);
$('workspace').setAttribute('aria-orientation', 'horizontal');
const themeButton = $('theme-toggle');
function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  if (document.documentElement) document.documentElement.dataset.theme = mode;
  if (themeButton)
    themeButton.setAttribute('aria-label', mode === 'light' ? '切换为暗夜主题' : '切换为晨光主题');
}
try {
  applyTheme(localStorage.getItem('proofpass:theme'));
} catch {
  applyTheme('dark');
}
if (themeButton) {
  themeButton.onclick = () => {
    const next = document.documentElement?.dataset.theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    try {
      localStorage.setItem('proofpass:theme', next);
    } catch {}
  };
}
updatePreview();
$('expiry-zone').textContent = `（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`;
$('compromise-option').hidden = !adapter.atomicGovernance;
$('save-org').onclick = () =>
  run(async () => {
    const id = institution();
    addressBook.merge([{ id, name: required('org-alias') }]);
    renderAddressBook();
    $('institution-name').textContent = institutionLabel(id);
    notify('机构已加入通讯录。');
  });
$('export-orgs').onclick = () =>
  run(async () => downloadJson('ProofPass-institutions.json', addressBook.read()));
$('import-orgs').onchange = () =>
  run(async () => {
    const file = $('import-orgs').files[0];
    try {
      if (!file || file.size > 100000) throw new Error('请选择 100 KB 内的通讯录文件。');
      addressBook.merge(JSON.parse(await file.text()));
      renderAddressBook();
      notify('机构通讯录已更新。');
    } finally {
      $('import-orgs').value = '';
    }
  });
try {
  renderAddressBook();
} catch {}
refreshDrafts();
window.addEventListener('storage', refreshDrafts);
window.addEventListener('offline', invalidateReport);
async function refreshNetwork() {
  if (config.deploymentStatus !== 'deployed') return;
  try {
    await adapter.getDeploymentInfo({ cache: true });
    const block = await adapter.latestBlock();
    $('network').textContent =
      `${local ? '本机测试链' : 'Sepolia 测试网'} · ${config.chainId} · 区块 ${Number(block.number)}`;
    $('network').dataset.verdict = 'pass';
  } catch {
    $('network').textContent = '网络状态待确认';
    $('network').dataset.verdict = 'warning';
  }
}
void refreshNetwork();
setInterval(refreshNetwork, 60000);
setInterval(() => {
  if (!expiresAt) return;
  const left = Math.ceil((expiresAt - Date.now()) / 1000);
  if (left > 0) $('result-age').textContent = `结果将在 ${left} 秒后过期`;
}, 1000);
permissions();
if (local) await run(connect);
else
  notify(
    config.deploymentStatus === 'deployed'
      ? '连接钱包进行操作，或导入凭证直接查询。'
      : '工作台暂未开放，请稍后再试。',
  );
