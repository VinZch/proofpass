// @ts-check
const messages = {
  NOT_REGISTERED: '未查到登记，内容暂无可比记录',
  CONTENT_MISMATCH: '凭证内容与登记不匹配',
  REPLACED: '旧版已被更正版替代',
  REVOKED: '已撤销',
  EMERGENCY_REVOKED: '已紧急撤销',
  KEY_COMPROMISED: '签发密钥在登记时已失陷',
  EXPIRED: '已过期',
  UNKNOWN_STATE: '记录状态异常或必要信息缺失，需要复核',
  ORG_DISABLED: '签发机构已停用',
  KEY_ROTATED: '签发密钥已轮换',
};

const recordReasons = {
  replaced: 'REPLACED',
  revoked: 'REVOKED',
  emergency_revoked: 'EMERGENCY_REVOKED',
};

/** @param {import('./types.js').VerificationFacts} facts @returns {import('./types.js').Decision} */
export function decideVerification(facts) {
  const { content, record, institution, key, expiry, holderBinding } = facts;
  if (record === 'absent')
    return {
      verdict: 'fail',
      technicalPass: false,
      canPresent: false,
      reasonCodes: ['NOT_REGISTERED'],
      conclusion: messages.NOT_REGISTERED + '。',
    };

  const failure = [
    content === 'mismatch' && 'CONTENT_MISMATCH',
    recordReasons[record],
    key === 'compromised' && 'KEY_COMPROMISED',
    expiry === 'expired' && 'EXPIRED',
    (content === 'unavailable' ||
      record === 'unknown' ||
      institution === 'unknown' ||
      key === 'unknown' ||
      expiry === 'unknown') &&
      'UNKNOWN_STATE',
  ].filter(Boolean);
  const warnings = [
    institution === 'disabled' && 'ORG_DISABLED',
    key === 'rotated' && 'KEY_ROTATED',
  ].filter(Boolean);
  const reasonCodes = [...failure, ...warnings];
  return {
    verdict: failure.length ? 'fail' : warnings.length ? 'warning' : 'pass',
    technicalPass: reasonCodes.length === 0,
    canPresent: failure.length === 0 && holderBinding === 'wallet',
    reasonCodes,
    conclusion: reasonCodes.length
      ? reasonCodes.map((code) => messages[code]).join('。') +
        (failure.length ? '。' : '。建议联系签发机构确认。')
      : '凭证内容匹配，链上记录有效，签发方状态正常。',
  };
}
