import { ZERO } from './protocol.js';
import { is32, isAddress } from '../chain/protocol.js';
import { shortId } from './verification.js';

const ACTIONS = ['登记新机构', '更换签发钱包', '启用 / 停用', '紧急撤销', '标记签发密钥失陷'];

export function createGovernanceController({
  $,
  document,
  window,
  adapter,
  config,
  runRead,
  getAccount,
  getRole,
  getGeneration,
  getReviewed,
  setReviewed,
  readRequest,
  obsoleteRead,
  invalidateProposal,
  assertCurrent,
  required,
  invalidField,
  needAccount,
  institution,
  refresh,
  reasonPackage,
  confirmAction,
  saveReason,
  invalidateReport,
  notify,
  details,
  fields,
}) {
  function proposalState(p) {
    if (p.executed) return '已执行';
    if (p.cancelled) return '已撤回';
    if (p.stale) return '机构状态已变化，提案失效';
    if (p.deadline <= (p.blockTimestamp ?? Date.now() / 1000)) return '已超时';
    return p.approvals >= p.threshold ? '可执行' : '待处理';
  }
  function proposalTarget(p) {
    if (p.action <= 1) return ['新签发钱包', p.key];
    if (p.action === 2) return ['机构状态', p.enabled ? '启用' : '停用'];
    if (p.action === 3) return ['凭证编号', p.credentialId];
    const packed = BigInt(p.credentialId);
    return [
      '失陷版本与起始时间',
      `v${packed >> 64n} · ${new Date(Number(packed & ((1n << 64n) - 1n)) * 1000).toLocaleString(undefined, { timeZoneName: 'short' })}`,
    ];
  }
  let drawerTrigger;
  function openProposalDrawer() {
    const drawer = $('proposal-drawer');
    const backdrop = $('proposal-drawer-backdrop');
    if (!drawer || !drawer.hidden) return;
    drawerTrigger = document.activeElement;
    drawer.hidden = false;
    drawer.setAttribute('aria-hidden', 'false');
    if (backdrop) backdrop.hidden = false;
    drawer.focus();
  }
  function closeProposalDrawer() {
    const drawer = $('proposal-drawer');
    const backdrop = $('proposal-drawer-backdrop');
    if (!drawer || drawer.hidden) return;
    drawer.hidden = true;
    drawer.setAttribute('aria-hidden', 'true');
    if (backdrop) backdrop.hidden = true;
    if (drawerTrigger?.isConnected && !drawerTrigger.disabled) drawerTrigger.focus();
    else if (!$('read-proposal').disabled) $('read-proposal').focus();
    drawerTrigger = undefined;
  }
  if ($('close-proposal-drawer')) $('close-proposal-drawer').onclick = closeProposalDrawer;
  if ($('proposal-drawer-backdrop')) $('proposal-drawer-backdrop').onclick = closeProposalDrawer;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeProposalDrawer();
  });
  function proposalTone(state) {
    if (state === '已执行') return 'ok';
    if (state === '可执行' || state === '待处理' || state === '待我批准') return 'warn';
    if (state === '已撤回' || state === '已超时') return 'neutral';
    return 'bad';
  }
  async function listProposals() {
    const target = $('proposal-list');
    const request = readRequest('proposals');
    target.textContent = '正在读取最近提案…';
    try {
      const entries = await adapter.recentProposals(getAccount() || null);
      request.check();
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
          rawState === '待处理' &&
          getAccount() &&
          !p.alreadyApproved &&
          getRole().includes('治理成员')
            ? '待我批准'
            : rawState;
        const tr = document.createElement('tr');
        const openThis = () =>
          runRead(async () => {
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
      request.check();
      target.textContent = '提案列表暂不可用，可输入编号重新查询。';
      throw error;
    } finally {
      request.finish();
    }
  }
  async function readProposal() {
    invalidateProposal('正在读取提案…');
    openProposalDrawer();
    const request = readRequest('proposal');
    try {
      const id = Number(required('proposal-id'));
      const p = await adapter.proposal(id, getAccount() || null);
      request.check();
      if (id !== Number($('proposal-id').value)) throw obsoleteRead;
      setReviewed(p);
      const title = document.createElement('strong');
      title.textContent = `提案 #${p.id} · ${ACTIONS[p.action]}`;
      $('proposal-summary').replaceChildren(
        title,
        fields([
          ['机构', p.institution],
          proposalTarget(p),
          ['批准', `${p.approvals} / ${p.threshold}`],
          [
            '当前账户',
            p.alreadyApproved === null ? '—' : p.alreadyApproved ? '已批准' : '尚未批准',
          ],
          ['截止', new Date(p.deadline * 1000).toLocaleString()],
          ['状态', proposalState(p)],
        ]),
      );
      details(p);
      notify('已加载提案详情，请确认后操作。');
    } catch (e) {
      request.check();
      invalidateProposal('提案读取失败，请重新查询。');
      throw e;
    } finally {
      request.finish();
    }
  }
  async function proposalAction(name) {
    const p = getReviewed();
    if (!p || p.id !== Number($('proposal-id').value)) throw new Error('请先查看该提案详情。');
    const actor = needAccount();
    const token = getGeneration();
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
    assertCurrent(token);
    const fresh = await adapter.proposal(p.id, actor);
    assertCurrent(token);
    const fieldsToCompare = [
      'action',
      'institution',
      'key',
      'enabled',
      'credentialId',
      'reasonHash',
      'revision',
      'deadline',
      'approvals',
      'threshold',
      'executed',
      'cancelled',
      'stale',
      'pending',
      'alreadyApproved',
      'canWithdraw',
    ];
    if (fieldsToCompare.some((field) => fresh[field] !== p[field])) {
      await readProposal();
      notify('提案状态已变化，请复核详情后重新确认。');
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
    const token = getGeneration();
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
    assertCurrent(token);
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
  return { closeProposalDrawer, listProposals, readProposal, proposalAction, propose };
}
