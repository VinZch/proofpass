import { ZERO, evaluateCredential, preparePackage } from './protocol.js';
import { is32, isAddress } from '../chain/protocol.js';

export function createIssuanceController({
  $,
  config,
  adapter,
  drafts,
  refreshDrafts,
  refresh,
  assertCurrent,
  getGeneration,
  getPackage,
  needAccount,
  institution,
  required,
  invalidField,
  reasonPackage,
  saveReason,
  confirmAction,
  downloadJson,
  fileName,
  setPackage,
  activateTab,
  verify,
  notify,
  details,
  invalidateReport,
  commitment,
  random32,
}) {
  async function issue() {
    const token = getGeneration();
    const actor = needAccount(),
      org = institution(),
      s = await refresh();
    if (!s.institution.enabled || s.institution.key !== actor)
      throw new Error('当前账户无签发权限，请使用该机构当前的签发钱包。');
    const correcting = $('operation').value === 'correct';
    const old = correcting ? required('old-id').toLowerCase() : ZERO;
    if (correcting && !is32(old)) invalidField('old-id', '原凭证编号格式有误，请粘贴完整编号。');
    if (correcting) {
      const oldRecord = await adapter.snapshot(org, old);
      assertCurrent(token);
      if (oldRecord.record.commitment === ZERO || oldRecord.record.revocationKind !== 0)
        invalidField('old-id', '原记录未登记或已失效，无法更正。');
    }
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
        `机构 ${org} · 新编号 ${next.payload.credentialId}。` +
          (correcting ? `旧编号 ${old}。` : '') +
          '确认后先下载含盐草稿，再请求钱包签名。' +
          (correcting ? '旧版将被新版替代，且会下载更正说明。' : ''),
      ))
    ) {
      notify('草稿已保存，交易尚未发送。');
      return;
    }
    assertCurrent(token);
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
      if (correcting) {
        const current = await adapter.snapshot(org, old);
        if (current.record.replacedBy !== next.payload.credentialId)
          throw new Error('原记录的后继编号待核对。');
      }
      await verify();
      notify(success + '，凭证文件可下载。');
    } catch (error) {
      $('verdict').textContent = '自动核验未完成，请稍后手动查询。';
      details({ receipt: next.receipt, verificationError: error.message });
      notify(success + '。自动核验暂不可用，请稍后手动查询。');
    }
  }
  async function revoke() {
    const pkg = getPackage();
    const token = getGeneration();
    if (!pkg) throw new Error('请先导入或签发凭证。');
    const actor = needAccount(),
      { institution: org, credentialId } = pkg.payload,
      s = await adapter.snapshot(org, credentialId);
    assertCurrent(token);
    const report = evaluateCredential(await preparePackage(pkg, config), s, config);
    if (report.facts.content !== 'match' || report.facts.record !== 'active')
      throw new Error('内容或登记状态不支持撤销，请重新核对凭证。');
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
        `机构 ${org} · 凭证 ${credentialId} · ${report.status}。撤销后不可恢复。确认后先下载撤销说明。`,
      ))
    )
      return;
    assertCurrent(token);
    saveReason(reason);
    await adapter.send('revoke', [org, credentialId, reason.reasonHash], actor);
    invalidateReport();
    try {
      await verify();
    } catch (error) {
      details({ error: error.message });
      notify('撤销交易已确认，核验待重查。');
      return;
    }
    notify('撤销交易已确认。');
  }
  return { issue, revoke };
}
