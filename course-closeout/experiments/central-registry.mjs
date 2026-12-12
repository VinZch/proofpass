import { canonical } from '../../chain/protocol.js';
import { decideVerification } from '../../shared/decision.js';

const encoder = new TextEncoder();
const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
const signatureAlgorithm = { name: 'ECDSA', hash: 'SHA-256' };
const signedBytes = ({ data, salt }) => encoder.encode('ProofPass:central-study:1:' + canonical({ data, salt }));

export async function newIssuer() {
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  return { privateKey: pair.privateKey, publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey) };
}
export async function signPackage(data, salt, privateKey) {
  const packageData = { data, salt };
  const signature = await crypto.subtle.sign(signatureAlgorithm, privateKey, signedBytes(packageData));
  return { ...packageData, signature: Array.from(new Uint8Array(signature)) };
}

export function centralRegistry({ trustedIssuers, records, organizations, events = [] }) {
  const lookup = (issuer, credentialId) => records[issuer + ':' + credentialId];
  function setEnabled(actor, issuer, enabled) {
    if (actor !== 'registry-admin' || !Object.hasOwn(trustedIssuers, issuer))
      throw new Error('未授权的登记变更。');
    if (organizations[issuer] === enabled) throw new Error('机构已处于目标状态。');
    organizations[issuer] = enabled;
    events.push({ action: 'setEnabled', actor, issuer, enabled });
  }
  function revoke(actor, issuer, credentialId) {
    if (actor !== 'registry-admin') throw new Error('未授权的登记变更。');
    const record = lookup(issuer, credentialId);
    if (!record || record.status !== 'active') throw new Error('记录不存在或已失效。');
    record.status = 'revoked';
    events.push({ action: 'revoke', actor, issuer, credentialId });
  }
  async function verify(pkg, confirmedTime) {
    const { data, signature } = pkg;
    const credentialId = data.credentialId;
    if (!Object.hasOwn(trustedIssuers, data.issuer))
      return { kind: 'invalid_input', code: 'UNTRUSTED_ISSUER', credentialId };
    const record = lookup(data.issuer, credentialId);
    const publicKey = await crypto.subtle.importKey('jwk', trustedIssuers[data.issuer], algorithm, false, ['verify']);
    const signed = await crypto.subtle.verify(signatureAlgorithm, publicKey, Uint8Array.from(signature), signedBytes(pkg));
    const facts = {
      content: record ? (signed && canonical(record.data) === canonical(data) && record.salt === pkg.salt ? 'match' : 'mismatch') : 'unavailable',
      record: record?.status ?? 'absent',
      institution: organizations[data.issuer] === true ? 'enabled' : organizations[data.issuer] === false ? 'disabled' : 'unknown',
      key: 'not_applicable',
      expiry: !record ? 'unknown' : record.data.validUntil <= confirmedTime ? 'expired' : 'valid',
      holderBinding: 'unbound',
    };
    return { kind: 'evaluated', credentialId, facts, ...decideVerification(facts) };
  }
  return { setEnabled, revoke, verify, snapshot: () => structuredClone({ records, organizations, events }) };
}
