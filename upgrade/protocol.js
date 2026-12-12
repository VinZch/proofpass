// @ts-check
import { saltedHash } from '../shared/commitment.js';
import { decideVerification } from '../shared/decision.js';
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
  if (Object.values(p).some((value) => typeof value === 'string' && !value.isWellFormed()))
    throw new Error('无效 Unicode 字符');
  return p;
}
/** @param {GovernedPackage} pkg @param {RegistryConfig} config */
export async function preparePackage(pkg, config) {
  const payload = validatePackage(pkg, config);
  const digest = await saltedHash(
    `ProofPass:v${payload.schemaVersion}:`,
    pkg.salt,
    canonical(payload),
  );
  return { payload, digest };
}
/** @param {GovernedPackage} pkg @param {RegistryConfig} config */
export async function commitment(pkg, config) {
  return (await preparePackage(pkg, config)).digest;
}

const recordStates = ['active', 'revoked', 'replaced', 'emergency_revoked'];
/** @param {number} value */
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

/**
 * @param {import('../shared/types.js').Record} record
 * @param {number} blockTimestamp
 * @param {number} compromisedAfter
 * @returns {Pick<import('../shared/types.js').VerificationFacts, 'record'|'expiry'> & { compromised: boolean }}
 */
function registeredState(record, blockTimestamp, compromisedAfter) {
  if (record.commitment === ZERO)
    return { record: 'absent', expiry: 'unknown', compromised: false };
  const recordState =
    is32(record.commitment) &&
    positiveInteger(record.registeredAt) &&
    isAddress(record.issuedBy) &&
    (record.previousId === ZERO || is32(record.previousId)) &&
    (record.replacedBy === ZERO || is32(record.replacedBy))
      ? recordStates[record.revocationKind]
      : undefined;
  return {
    record: /** @type {import('../shared/types.js').VerificationFacts['record']} */ (
      recordState ?? 'unknown'
    ),
    expiry:
      positiveInteger(record.validUntil) && positiveInteger(blockTimestamp)
        ? record.validUntil <= blockTimestamp
          ? 'expired'
          : 'valid'
        : 'unknown',
    compromised:
      positiveInteger(compromisedAfter) &&
      positiveInteger(record.registeredAt) &&
      record.registeredAt >= compromisedAfter,
  };
}

function statusLabel({ record, key, expiry }) {
  const labels = {
    absent: '未登记',
    replaced: '已被更正版替代',
    revoked: '已撤销',
    emergency_revoked: '已紧急撤销',
    unknown: '记录状态异常',
  };
  if (record !== 'active' && record !== 'unknown') return labels[record];
  if (key === 'compromised') return '签发密钥在登记时已失陷';
  if (expiry === 'expired') return '已过期';
  if (record === 'unknown' || expiry === 'unknown' || key === 'unknown') return labels.unknown;
  return '有效';
}

/** @param {import('../shared/types.js').Record} record @param {number} blockTimestamp */
export function recordStatus(record, blockTimestamp, compromisedAfter = 0) {
  const state = registeredState(record, blockTimestamp, compromisedAfter);
  return statusLabel({ ...state, key: state.compromised ? 'compromised' : 'not_applicable' });
}

/**
 * @param {Awaited<ReturnType<typeof preparePackage>>} prepared
 * @param {import('../shared/types.js').Snapshot} snapshot
 * @param {RegistryConfig} config
 */
export function evaluateCredential({ payload: p, digest }, snapshot, config) {
  const r = snapshot.record;
  const org = snapshot.institution;
  const state = registeredState(r, snapshot.query.blockTimestamp, snapshot.compromisedAfter);
  const exists = state.record !== 'absent';
  const knownOrg =
    positiveInteger(org.epoch) && isAddress(org.key) && typeof org.enabled === 'boolean';
  const integrity =
    exists &&
    r.commitment === digest &&
    r.validUntil === p.validUntil &&
    r.issuedBy === p.issuer &&
    r.keyEpoch === p.keyEpoch &&
    r.previousId === p.previousId;
  const knownKey =
    knownOrg &&
    positiveInteger(r.keyEpoch) &&
    r.keyEpoch <= org.epoch &&
    (r.keyEpoch === org.epoch ? r.issuedBy === org.key : r.issuedBy !== org.key) &&
    (snapshot.compromisedAfter === undefined ||
      snapshot.compromisedAfter === 0 ||
      positiveInteger(snapshot.compromisedAfter));
  /** @type {import('../shared/types.js').VerificationFacts} */
  const facts = {
    content: exists && is32(r.commitment) ? (integrity ? 'match' : 'mismatch') : 'unavailable',
    record: state.record,
    institution: !knownOrg ? 'unknown' : org.enabled ? 'enabled' : 'disabled',
    key: state.compromised
      ? 'compromised'
      : !exists || !knownKey
        ? 'unknown'
        : r.keyEpoch < org.epoch
          ? 'rotated'
          : 'current',
    expiry: state.expiry,
    holderBinding: p.schemaVersion === 4 ? 'wallet' : 'unbound',
  };
  return {
    mode: config.mode,
    ...decideVerification(facts),
    reportVersion: /** @type {const} */ (2),
    facts,
    status: statusLabel(facts),
    integrity,
    institution: p.institution,
    credentialId: p.credentialId,
    issuer: exists ? r.issuedBy : p.issuer,
    keyEpoch: exists ? r.keyEpoch : p.keyEpoch,
    currentKey: org.key,
    institutionEnabled: org.enabled,
    currentEpoch: org.epoch,
    validUntil: exists ? r.validUntil : null,
    registeredAt: exists ? r.registeredAt : null,
    revokedAt: exists ? r.revokedAt : null,
    previousId: r.previousId,
    replacedBy: r.replacedBy,
    revocationKind: r.revocationKind,
    reasonHash: r.reasonHash,
    holder: '未验证',
    school: '未审批',
    query: snapshot.query,
  };
}

/**
 * @param {GovernedPackage} pkg
 * @param {{snapshot(institution: string, id: string): Promise<import('../shared/types.js').Snapshot>}} adapter
 * @param {RegistryConfig} config
 */
export async function verifyPackage(pkg, adapter, config) {
  const prepared = await preparePackage(pkg, config);
  const { institution, credentialId } = prepared.payload;
  return evaluateCredential(prepared, await adapter.snapshot(institution, credentialId), config);
}
