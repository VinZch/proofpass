import { TypedDataEncoder, verifyTypedData } from '../chain/vendor/ethers.js';
import { is32, isAddress, random32 } from '../chain/protocol.js';
import { commitment, validatePackage, verifyPackage } from './protocol.js';

const challengeSeconds = 600;
const storagePrefix = 'proofpass:holder-challenge:v1:';
const fields = [
  { name: 'nonce', type: 'bytes32' },
  { name: 'institution', type: 'bytes32' },
  { name: 'credentialId', type: 'bytes32' },
  { name: 'credentialCommitment', type: 'bytes32' },
  { name: 'holder', type: 'address' },
  { name: 'audience', type: 'string' },
  { name: 'purpose', type: 'string' },
  { name: 'issuedAt', type: 'uint64' },
  { name: 'expiresAt', type: 'uint64' },
];
const types = { HolderPresentation: fields };
const challengeKeys = ['version', 'chainId', 'registryAddress', ...fields.map(({ name }) => name)];

const nowSeconds = () => Math.floor(Date.now() / 1000);
const validText = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 120 &&
  value === value.trim() &&
  value.isWellFormed() &&
  !/[\p{Cc}\p{Cf}]/u.test(value);

function typedChallenge(challenge, config, now) {
  if (
    !challenge ||
    Object.keys(challenge).length !== challengeKeys.length ||
    !challengeKeys.every((key) => Object.hasOwn(challenge, key)) ||
    challenge.version !== 1 ||
    challenge.chainId !== config.chainId ||
    challenge.registryAddress !== config.registryAddress?.toLowerCase() ||
    !isAddress(challenge.registryAddress) ||
    ![
      challenge.nonce,
      challenge.institution,
      challenge.credentialId,
      challenge.credentialCommitment,
    ].every(is32) ||
    !isAddress(challenge.holder) ||
    !validText(challenge.audience) ||
    !validText(challenge.purpose) ||
    !Number.isSafeInteger(challenge.issuedAt) ||
    challenge.issuedAt <= 0 ||
    challenge.issuedAt > now + 60 ||
    challenge.expiresAt !== challenge.issuedAt + challengeSeconds
  )
    throw new Error('挑战格式、网络或合约不匹配。');
  if (challenge.expiresAt <= now) throw new Error('持有人挑战已过期，请重新生成。');
  const domain = {
    name: 'ProofPass Holder Presentation',
    version: '1',
    chainId: challenge.chainId,
    verifyingContract: challenge.registryAddress,
  };
  const message = Object.fromEntries(fields.map(({ name }) => [name, challenge[name]]));
  return { domain, message };
}

function holderPayload(pkg, config) {
  const payload = validatePackage(pkg, config);
  if (payload.schemaVersion !== 4) throw new Error('该凭证没有绑定持有人钱包。');
  return payload;
}

async function matchChallenge(pkg, challenge, config, now) {
  const payload = holderPayload(pkg, config);
  const typed = typedChallenge(challenge, config, now);
  if (
    challenge.holder !== payload.holderAddress ||
    challenge.institution !== payload.institution ||
    challenge.credentialId !== payload.credentialId ||
    challenge.credentialCommitment !== (await commitment(pkg, config))
  )
    throw new Error('挑战与已导入的凭证或持有人钱包不匹配。');
  return typed;
}

function withChallengeStore(action, verifier) {
  const locks = verifier?.locks ?? globalThis.navigator?.locks;
  if (!locks)
    throw new Error('此浏览器无法安全保存一次性挑战，请在 HTTPS 工作台使用支持的浏览器。');
  return locks.request(storagePrefix, () => action(verifier?.storage ?? globalThis.localStorage));
}

const fingerprint = ({ domain, message }) => TypedDataEncoder.hash(domain, types, message);

export async function createHolderChallenge(pkg, adapter, config, audience, purpose, verifier) {
  const p = holderPayload(pkg, config);
  if (!validText(audience) || !validText(purpose))
    throw new Error('请填写接收学校和用途，各限 120 字。');
  const result = await verifyPackage(pkg, adapter, config);
  if (!result.integrity || result.status !== '有效')
    throw new Error('当前凭证无法发起持有人挑战。');
  const credentialCommitment = await commitment(pkg, config);
  const now = verifier?.now ?? nowSeconds;
  return withChallengeStore((storage) => {
    const issuedAt = now();
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(storagePrefix)) continue;
      const expiresAt = Number(storage.getItem(key)?.match(/^([1-9]\d*):0x[0-9a-f]{64}$/)?.[1]);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt) storage.removeItem(key);
    }
    const challenge = {
      version: 1,
      chainId: config.chainId,
      registryAddress: p.registryAddress,
      nonce: random32(),
      institution: p.institution,
      credentialId: p.credentialId,
      credentialCommitment,
      holder: p.holderAddress,
      audience,
      purpose,
      issuedAt,
      expiresAt: issuedAt + challengeSeconds,
    };
    const hash = fingerprint(typedChallenge(challenge, config, issuedAt));
    storage.setItem(storagePrefix + challenge.nonce, `${challenge.expiresAt}:${hash}`);
    return challenge;
  }, verifier);
}

export async function holderSigningPayload(pkg, challenge, config, now = nowSeconds()) {
  const { domain, message } = await matchChallenge(pkg, challenge, config, now);
  return TypedDataEncoder.getPayload(domain, types, message);
}

export function verifyHolderSignature({ domain, message }, signature) {
  if (typeof signature !== 'string' || !/^0x[0-9a-f]{130}$/i.test(signature))
    throw new Error('持有人签名格式无效。');
  let signer;
  try {
    signer = verifyTypedData(domain, types, message, signature).toLowerCase();
  } catch {
    throw new Error('持有人签名无效。');
  }
  if (signer !== message.holder) throw new Error('签名与凭证绑定的持有人钱包不匹配。');
  return signer;
}

export async function acceptHolderPresentation(pkg, proof, adapter, config, verifier) {
  if (proof?.version !== 1) throw new Error('持有人出示文件格式无效。');
  const now = verifier?.now ?? nowSeconds;
  const challenge = proof.challenge;
  const typed = await matchChallenge(pkg, challenge, config, now());
  const signer = verifyHolderSignature(typed, proof.signature);
  const report = await verifyPackage(pkg, adapter, config);
  if (!report.integrity || report.status !== '有效')
    throw new Error('当前凭证无法接受持有人出示。');
  const key = storagePrefix + challenge.nonce;
  const challengeHash = fingerprint(typed);
  const value = `${challenge.expiresAt}:${challengeHash}`;
  return withChallengeStore((storage) => {
    const acceptedAt = now();
    if (challenge.expiresAt <= acceptedAt) throw new Error('持有人挑战已过期，请重新生成。');
    if (storage.getItem(key) !== value)
      throw new Error('挑战已使用、已变更，或不属于此核验浏览器。');
    verifier?.assertCurrent?.();
    storage.removeItem(key);
    return {
      ...report,
      holderPresentation: {
        version: challenge.version,
        state: '钱包控制已验证',
        address: signer,
        challengeHash,
        audience: challenge.audience,
        purpose: challenge.purpose,
        acceptedAt: new Date(acceptedAt * 1000).toISOString(),
        expiresAt: new Date(challenge.expiresAt * 1000).toISOString(),
      },
    };
  }, verifier);
}
