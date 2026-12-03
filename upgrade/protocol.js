// @ts-check
import { saltedHash, verificationVerdict } from '../shared/commitment.js';
import { canonical, is32, isAddress } from '../chain/protocol.js';
export const ZERO = '0x' + '0'.repeat(64);
/** @typedef {import('../shared/types.js').CredentialPackage<import('../shared/types.js').GovernedPayload>} GovernedPackage */
/** @typedef {import('../shared/types.js').RegistryConfig} RegistryConfig */
/** @param {GovernedPackage} pkg @param {RegistryConfig} config */
export function validatePackage(pkg, config) {
  const p = pkg?.payload;
  const fields = [
    'schemaVersion',
    'chainId',
    'registryAddress',
    'institution',
    'issuer',
    'keyEpoch',
    'credentialId',
    'previousId',
    'title',
    'holderRef',
    'validUntil',
  ];
  if (p?.schemaVersion === 4) fields.push('holderAddress');
  if (!p || Object.keys(p).sort().join() !== fields.sort().join())
    throw new Error('凭证文件格式不受支持，请导入当前工作台导出的凭证文件。');
  if (
    ![3, 4].includes(p.schemaVersion) ||
    p.chainId !== config.chainId ||
    p.registryAddress !== config.registryAddress?.toLowerCase()
  )
    throw new Error('此凭证与当前工作台的网络或合约不匹配，请检查凭证文件。');
  if (p.schemaVersion === 4 && !isAddress(p.holderAddress))
    throw new Error('凭证绑定的持有人钱包地址无效。');
  if (
    !is32(p.institution) ||
    !is32(p.credentialId) ||
    !is32(pkg.salt) ||
    !isAddress(p.issuer) ||
    !(p.previousId === ZERO || is32(p.previousId))
  )
    throw new Error('凭证文件中的机构、编号或签发信息格式有误，请检查原文件。');
  if (
    !Number.isSafeInteger(p.keyEpoch) ||
    p.keyEpoch < 1 ||
    !Number.isSafeInteger(p.validUntil) ||
    p.validUntil < 1
  )
    throw new Error('凭证的签发版本或有效期格式有误，请检查原文件。');
  for (const k of ['title', 'holderRef'])
    if (typeof p[k] !== 'string' || !p[k].length || p[k].length > 200)
      throw new Error('凭证标题与持有人代号均须填写 1 至 200 个字符。');
  canonical(p);
  return p;
}
/** @param {GovernedPackage} pkg @param {RegistryConfig} config */
export async function commitment(pkg, config) {
  validatePackage(pkg, config);
  return saltedHash(`ProofPass:v${pkg.payload.schemaVersion}:`, pkg.salt, canonical(pkg.payload));
}
/** @param {import('../shared/types.js').Record} record @param {number} blockTimestamp */
export function recordStatus(record, blockTimestamp, compromisedAfter = 0) {
  if (record.commitment === ZERO) return '未登记';
  if (record.revocationKind === 2) return '已被更正版替代';
  if (record.revocationKind === 3) return '已紧急撤销';
  if (record.revocationKind) return '已撤销';
  if (compromisedAfter && record.registeredAt >= compromisedAfter) return '签发密钥在登记时已失陷';
  if (record.validUntil <= blockTimestamp) return '已过期';
  return '有效';
}
/**
 * @param {GovernedPackage} pkg
 * @param {{snapshot(institution: string, id: string): Promise<import('../shared/types.js').Snapshot>}} adapter
 * @param {RegistryConfig} config
 */
export async function verifyPackage(pkg, adapter, config) {
  const p = validatePackage(pkg, config),
    digest = await commitment(pkg, config),
    snapshot = await adapter.snapshot(p.institution, p.credentialId),
    r = snapshot.record;
  const integrity =
    r.commitment === digest &&
    r.validUntil === p.validUntil &&
    r.issuedBy === p.issuer &&
    r.keyEpoch === p.keyEpoch &&
    r.previousId === p.previousId;
  const status = recordStatus(r, snapshot.query.blockTimestamp, snapshot.compromisedAfter);
  const warnings = [];
  if (!snapshot.institution.enabled) warnings.push('签发机构已停用');
  if (p.keyEpoch < snapshot.institution.epoch) warnings.push('签发密钥已轮换');
  const verdict = verificationVerdict({ integrity, active: status === '有效', status, warnings });
  return {
    mode: config.mode,
    ...verdict,
    status,
    integrity,
    institution: p.institution,
    credentialId: p.credentialId,
    issuer: p.issuer,
    keyEpoch: p.keyEpoch,
    currentKey: snapshot.institution.key,
    institutionEnabled: snapshot.institution.enabled,
    currentEpoch: snapshot.institution.epoch,
    previousId: r.previousId,
    replacedBy: r.replacedBy,
    revocationKind: r.revocationKind,
    reasonHash: r.reasonHash,
    holder: '未验证',
    school: '未审批',
    query: snapshot.query,
  };
}
