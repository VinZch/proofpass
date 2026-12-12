// @ts-check
import { saltedHash } from '../shared/commitment.js';
import { decideVerification } from '../shared/decision.js';
// Protocol v2: restricted JSON schema; lexicographic UTF-16 keys, no floats or Unicode normalization.
/** @param {unknown} value @returns {string} */
export function canonical(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new Error('无效 Unicode 字符');
    return JSON.stringify(value);
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && Object.getPrototypeOf(value) === Object.prototype)
    return (
      '{' +
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => canonical(key) + ':' + canonical(entry))
        .join(',') +
      '}'
    );
  throw new Error('协议仅允许 JSON 对象、字符串、安全整数、布尔值及 null');
}
/** @param {Iterable<number>} bytes */
export const hex = (bytes) =>
  '0x' + [...bytes].map((n) => n.toString(16).padStart(2, '0')).join('');
export const random32 = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const is32 = (s) => typeof s === 'string' && /^0x[0-9a-f]{64}$/.test(s) && !/^0x0+$/.test(s);
export const isAddress = (s) =>
  typeof s === 'string' && /^0x[0-9a-f]{40}$/.test(s) && !/^0x0+$/.test(s);
/** @typedef {import('../shared/types.js').CredentialPackage<import('../shared/types.js').BasePayload>} BasePackage */
/** @typedef {import('../shared/types.js').RegistryConfig} RegistryConfig */
/** @param {BasePackage} pkg @param {RegistryConfig} config */
export function validatePackage(pkg, config) {
  const p = pkg?.payload;
  const fields = [
    'schemaVersion',
    'chainId',
    'registryAddress',
    'issuer',
    'credentialId',
    'title',
    'category',
    'level',
    'holderRef',
    'validUntil',
  ];
  if (!p || Object.keys(p).sort().join() !== fields.sort().join())
    throw new Error('载荷字段不符合 v2 协议');
  if (
    p.schemaVersion !== 2 ||
    p.chainId !== config.chainId ||
    p.registryAddress !== config.registryAddress?.toLowerCase()
  )
    throw new Error('拒绝不受信任的网络或合约');
  if (!isAddress(p.issuer) || !is32(p.credentialId) || !is32(pkg.salt))
    throw new Error('地址 / ID / 盐格式错误');
  if (!Number.isSafeInteger(p.validUntil) || p.validUntil <= 0) throw new Error('有效期格式错误');
  for (const key of ['title', 'category', 'level', 'holderRef'])
    if (typeof p[key] !== 'string' || p[key].length < 1 || p[key].length > 200)
      throw new Error('字段长度错误：' + key);
  if (Object.values(p).some((value) => typeof value === 'string' && !value.isWellFormed()))
    throw new Error('无效 Unicode 字符');
  return p;
}
/** @param {BasePackage} pkg @param {RegistryConfig} config */
export async function preparePackage(pkg, config) {
  const payload = validatePackage(pkg, config);
  const digest = await saltedHash('ProofPass:v2:', pkg.salt, canonical(payload));
  return { payload, digest };
}
/** @param {BasePackage} pkg @param {RegistryConfig} config */
export async function commitment(pkg, config) {
  return (await preparePackage(pkg, config)).digest;
}
/**
 * @param {BasePackage} pkg
 * @param {{getRecord(issuer: string, id: string): Promise<{exists: boolean, commitment: string, validUntil: number, revoked: boolean, blockTimestamp: number, issuerEnabled?: boolean, revokedAt?: number, query: import('../shared/types.js').Query}>}} adapter
 * @param {RegistryConfig} config
 */
export async function verifyPackage(pkg, adapter, config) {
  const { payload: p, digest } = await preparePackage(pkg, config);
  const record = await adapter.getRecord(p.issuer, p.credentialId);
  const integrity =
    record.exists && record.commitment === digest && record.validUntil === p.validUntil;
  /** @type {import('../shared/types.js').VerificationFacts} */
  const facts = {
    content: !record.exists ? 'unavailable' : integrity ? 'match' : 'mismatch',
    record:
      record.exists === false
        ? 'absent'
        : record.exists !== true
          ? 'unknown'
          : record.revoked === true
            ? 'revoked'
            : record.revoked === false
              ? 'active'
              : 'unknown',
    institution:
      !record.exists || typeof record.issuerEnabled !== 'boolean'
        ? 'unknown'
        : record.issuerEnabled
          ? 'enabled'
          : 'disabled',
    key: 'not_applicable',
    expiry:
      !record.exists ||
      !Number.isSafeInteger(record.validUntil) ||
      !Number.isSafeInteger(record.blockTimestamp) ||
      record.validUntil <= 0 ||
      record.blockTimestamp <= 0
        ? 'unknown'
        : record.validUntil <= record.blockTimestamp
          ? 'expired'
          : 'valid',
    holderBinding: 'unbound',
  };
  const status =
    facts.record === 'absent'
      ? '未登记'
      : facts.record === 'revoked'
        ? '已撤销'
        : facts.expiry === 'expired'
          ? '已过期'
          : facts.record === 'unknown' || facts.expiry === 'unknown'
            ? '记录状态异常'
            : 'Active';
  return {
    ...decideVerification(facts),
    reportVersion: /** @type {const} */ (2),
    facts,
    issuerEnabled: record.issuerEnabled,
    revokedAt: record.revokedAt ?? null,
    source: record.exists
      ? '可信部署内的原签发地址登记（地址与现实机构的绑定仍需线下确认）'
      : '未找到登记',
    integrity: integrity ? '匹配' : '不匹配',
    status,
    holder: '未验证',
    school:
      '未审批；演示目录匹配：' +
      ((p.category === '竞赛获奖' && p.level === '省级一等奖') ||
      (p.category === '技能证书' && p.level === '高级')
        ? '是'
        : '否'),
    policyVersion: config.policyVersion,
    issuer: p.issuer,
    credentialId: p.credentialId,
    commitment: digest,
    query: { ...record.query, blockTimestamp: record.blockTimestamp },
  };
}
