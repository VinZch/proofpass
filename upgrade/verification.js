import { ZERO } from './protocol.js';
import { is32 } from '../chain/protocol.js';

/** @param {Awaited<ReturnType<import('./protocol.js').verifyPackage>>} report */
export function buildVerdictChecks(report) {
  const { facts, keyEpoch, currentEpoch, validUntil, query } = report;
  const content = {
    match: ['哈希匹配', 'pass'],
    mismatch: ['内容不匹配', 'fail'],
    unavailable: [facts.record === 'absent' ? '无可比记录' : '内容尚未核对', 'info'],
  }[facts.content];
  const registry = {
    absent: ['未登记', 'info'],
    active: ['有效 · 未撤销', 'pass'],
    replaced: ['已被更正版替代', 'fail'],
    revoked: ['已撤销', 'fail'],
    emergency_revoked: ['已紧急撤销', 'fail'],
    unknown: ['记录状态异常', 'warning'],
  }[facts.record];
  const organization =
    facts.key === 'compromised'
      ? [`密钥已失陷 · v${keyEpoch}`, 'fail']
      : facts.key === 'unknown' || facts.institution === 'unknown'
        ? ['待确认', 'info']
        : facts.institution === 'disabled'
          ? [`已停用 · v${keyEpoch}`, 'warning']
          : facts.key === 'rotated'
            ? [`旧密钥 · v${keyEpoch}/${currentEpoch}`, 'warning']
            : [`启用 · v${keyEpoch}`, 'pass'];
  const days = Math.ceil((validUntil - query.blockTimestamp) / 86400);
  const expiry =
    facts.expiry === 'unknown'
      ? ['待确认', 'info']
      : facts.expiry === 'expired'
        ? ['已过期', 'fail']
        : [`剩余 ${days} 天`, days <= 30 ? 'warning' : 'pass'];
  return [
    ['内容完整性', content],
    ['登记状态', registry],
    ['机构与密钥', organization],
    ['有效期', expiry],
  ].map(([label, [value, state]]) => ({ label, value, state }));
}

export function shortId(value) {
  const s = String(value || '');
  return s.length > 18 ? `${s.slice(0, 10)}…${s.slice(-6)}` : s;
}

export function buildVersionTimeline(report, jumpTo) {
  const { previousId, replacedBy, credentialId, status, facts } = report;
  const hasPrev = is32(previousId);
  const hasNext = is32(replacedBy);
  if (!hasPrev && !hasNext && facts.record !== 'replaced') return [];
  return [
    hasNext && {
      title: '新版本 · 已替代当前凭证',
      detail: shortId(replacedBy),
      actionLabel: '查看新版',
      onSelect: () => jumpTo(replacedBy),
    },
    {
      title: facts.record === 'replaced' ? '当前凭证 · 已被替代' : '当前凭证',
      detail: `${shortId(credentialId)} · ${status}`,
      current: facts.record !== 'replaced',
    },
    !hasNext && facts.record === 'replaced' && { title: '未确认后继版本' },
    hasPrev && {
      title: '上一版本 · 原凭证',
      detail: shortId(previousId),
      actionLabel: '查看旧版',
      onSelect: () => jumpTo(previousId),
    },
  ].filter(Boolean);
}

export function createVerificationController({
  $,
  config,
  adapter,
  window,
  runRead,
  getCurrentPackage,
  setCurrentPackage,
  setHistory,
  showReport,
  startExpiry,
  institutionLabel,
  institution,
  invalidateReport,
  invalidateHistory,
  invalidateProposal,
  permissions,
  readRequest,
  obsoleteRead,
  verifyPackage,
  recordStatus,
  validatePackage,
  required,
  invalidField,
  userMessage,
  renderVerdict,
  notify,
  details,
  fields,
}) {
  function setPackage(value) {
    setCurrentPackage(value);
    const pkg = value;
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
    const credential = getCurrentPackage();
    if (!credential) throw new Error('请先导入凭证文件。');
    invalidateReport();
    const request = readRequest('verify');
    $('verdict').textContent = '正在查询凭证状态…';
    try {
      const result = await verifyPackage(credential, adapter, config);
      request.check();
      if (getCurrentPackage() !== credential) throw obsoleteRead;
      showVerification(result);
      notify('当前凭证状态：' + result.status);
    } catch (error) {
      request.check();
      $('verdict').textContent = '本次核验未完成，请重新查询。';
      throw error;
    } finally {
      request.finish();
    }
  }
  function showVerification(result) {
    showReport(result);
    $('report').disabled = false;
    $('result-age').textContent = '查询于 ' + new Date(result.query.at).toLocaleString();
    renderVerdict(
      $('verdict'),
      result,
      [
        ['记录', result.status],
        [
          '内容',
          { match: '匹配', mismatch: '不匹配', unavailable: '无可比记录' }[result.facts.content],
        ],
        ['撤销时间', result.revokedAt ? new Date(result.revokedAt * 1000).toLocaleString() : '—'],
        [
          '登记有效期',
          result.validUntil ? new Date(result.validUntil * 1000).toLocaleString() : '—',
        ],
        ['持有人', result.holder],
        ['学校认定', result.school],
        ['密钥版本', result.keyEpoch],
        ['查询区块', result.query.blockNumber],
        ...(result.holderPresentation ? [['持有人出示', result.holderPresentation.state]] : []),
      ],
      result.replacedBy && result.replacedBy !== ZERO
        ? () =>
            runRead(async () => {
              $('record-lookup').open = true;
              $('lookup-institution').value = result.institution;
              $('history-id').value = result.replacedBy;
              await query();
              $('history-result').scrollIntoView({ block: 'nearest' });
            })
        : null,
      {
        checks: buildVerdictChecks(result),
        versions: buildVersionTimeline(result, (targetId) => {
          $('record-lookup').open = true;
          $('lookup-institution').value = result.institution;
          $('history-id').value = targetId;
          return runRead(async () => {
            await query();
            $('history-result').scrollIntoView?.({ block: 'nearest' });
          });
        }),
      },
    );
    details(result);
    startExpiry(() => {
      invalidateReport();
      $('verdict').textContent = '结果已过期，点击“查询凭证状态”重新核验。';
    });
  }
  function lookupInstitution() {
    const value = $('lookup-institution').value.trim().toLowerCase();
    if (!value) return institution();
    if (!is32(value)) invalidField('lookup-institution', '请输入完整机构编号。');
    return value;
  }
  async function query() {
    invalidateHistory('正在查询凭证状态…');
    const request = readRequest('history');
    try {
      const id = required('history-id').toLowerCase(),
        org = lookupInstitution(),
        snapshot = await adapter.snapshot(org, id);
      request.check();
      if (org !== lookupInstitution() || id !== $('history-id').value.trim().toLowerCase())
        throw obsoleteRead;
      setHistory(snapshot);
      const history = snapshot;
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
          ['登记有效期', date(r.validUntil)],
          ['登记时间', date(r.registeredAt)],
          ['撤销时间', date(r.revokedAt)],
          ['查询区块', history.query.blockNumber],
          ['查询时间', new Date(history.query.at).toLocaleString()],
          ['内容完整性', '内容尚未核对，导入凭证文件后可核验'],
        ]),
      );
      details(history);
      notify('记录已查询：' + status);
    } catch (e) {
      request.check();
      invalidateHistory('本次查询未完成，无法确认该凭证状态。请检查网络、机构与编号后重试。');
      throw e;
    } finally {
      request.finish();
    }
  }
  async function importCredential(read, { verifyAfter = false, fragment = false } = {}) {
    setCurrentPackage(null);
    invalidateReport();
    invalidateHistory('正在导入新的凭证，请稍后查询。');
    $('history-id').value = '';
    $('package-info').classList.add('empty');
    $('package-info').textContent = '正在检查导入文件';
    try {
      const value = await read();
      validatePackage(value, config);
      setPackage(value);
      if (fragment) window.history.replaceState(null, '', '#history');
      $('import').removeAttribute('aria-invalid');
      notify('已导入，尚未查询最新状态');
    } catch (e) {
      if (e.name === 'SyntaxError') e.code = 'INVALID_PACKAGE_JSON';
      $('package-info').textContent = '导入失败：' + userMessage(e);
      $('import').setAttribute('aria-invalid', 'true');
      $('import').value = '';
      throw e;
    }
    if (verifyAfter) await verify();
  }
  return { setPackage, verify, showVerification, query, importCredential };
}

export function bindPresentationForm({
  $,
  window,
  config,
  adapter,
  local,
  selectWallet,
  run,
  required,
  invalidField,
  presentationSession,
  invalidateReport,
  showVerification,
  notify,
  downloadJson,
  createHolderChallenge,
  holderSigningPayload,
  verifyHolderSignature,
  acceptHolderPresentation,
}) {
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
      const { credential, assertCurrent } = presentationSession();
      const challenge = await createHolderChallenge(
        credential,
        adapter,
        config,
        required('holder-audience'),
        required('holder-purpose'),
        { assertCurrent },
      );
      assertCurrent();
      downloadJson('ProofPass-holder-challenge.json', challenge);
      $('holder-proof-status').textContent = '挑战已下载，10 分钟内有效。请发给持有人。';
      notify('挑战已生成。');
    });
  $('holder-sign').onclick = () =>
    run(async () => {
      const { credential, assertCurrent } = presentationSession();
      const challenge = await readPresentationFile('holder-challenge-file');
      const signingPayload = await holderSigningPayload(credential, challenge, config);
      assertCurrent();
      const signer = local ? window.ethereum : await selectWallet();
      if (!signer) throw new Error('请连接支持 EIP-712 的持有人钱包。');
      const [address] = await signer.request({ method: 'eth_requestAccounts' });
      if (address?.toLowerCase() !== challenge.holder)
        throw new Error('请切换到凭证绑定的持有人钱包。');
      const chain = await signer.request({ method: 'eth_chainId' });
      if (Number(BigInt(chain)) !== config.chainId)
        throw new Error('请将持有人钱包切换至当前工作台网络。');
      assertCurrent();
      const signature = await signer.request({
        method: 'eth_signTypedData_v4',
        params: [address, JSON.stringify(signingPayload)],
      });
      assertCurrent();
      verifyHolderSignature(signingPayload, signature);
      if (challenge.expiresAt * 1000 <= Date.now())
        throw new Error('持有人挑战已过期，请重新生成。');
      downloadJson('ProofPass-holder-presentation.json', { version: 1, challenge, signature });
      $('holder-proof-status').textContent = '出示文件已下载，请发给生成挑战的核验方。';
      notify('持有人签名已完成。');
    });
  $('holder-accept').onclick = () =>
    run(async () => {
      const { credential, assertCurrent: assertCurrentPresentation } = presentationSession();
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
}
