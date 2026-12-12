// @ts-check
import { decideVerification } from './decision.js';
/** @param {string} prefix @param {string} salt @param {string} text */
export async function saltedHash(prefix, salt, text) {
  const encode = new TextEncoder();
  const domain = encode.encode(prefix);
  const body = encode.encode(text);
  const bytes = new Uint8Array(domain.length + 32 + body.length);
  bytes.set(domain);
  bytes.set(
    Uint8Array.from(salt.slice(2).match(/../g), (byte) => parseInt(byte, 16)),
    domain.length,
  );
  bytes.set(body, domain.length + 32);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return '0x' + Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {{integrity: boolean, active: boolean, status: string, warnings?: string[]}} result
 * @returns {{verdict: 'pass' | 'warning' | 'fail', technicalPass: boolean, conclusion: string}}
 */
export function verificationVerdict({ integrity, active, status, warnings = [] }) {
  const { verdict, technicalPass, conclusion } = decideVerification({
    content: integrity ? 'match' : 'mismatch',
    record: active ? 'active' : 'unknown',
    institution: warnings.length ? 'disabled' : 'enabled',
    key: 'not_applicable',
    expiry: 'valid',
    holderBinding: 'unbound',
  });
  const legacyConclusion =
    verdict === 'fail'
      ? [!active ? status : '', !integrity ? '凭证内容与登记不匹配' : '']
          .filter(Boolean)
          .join('。') + '。'
      : verdict === 'warning'
        ? warnings.join('。') + '。建议联系签发机构确认。'
        : conclusion;
  return { verdict, technicalPass, conclusion: legacyConclusion };
}
