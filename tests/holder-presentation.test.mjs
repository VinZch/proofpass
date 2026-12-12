import assert from 'node:assert/strict';
import test from 'node:test';
import { Wallet } from 'ethers';
import { saltedHash } from '../shared/commitment.js';
import { canonical } from '../chain/protocol.js';
import { ZERO, commitment, validatePackage } from '../upgrade/protocol.js';
import {
  acceptHolderPresentation,
  createHolderChallenge,
  holderSigningPayload,
} from '../upgrade/presentation.js';

const bytes = (digit, size) => '0x' + digit.repeat(size * 2);
const config = { chainId: 31337, registryAddress: bytes('a', 20) };
const holder = Wallet.createRandom();

function verifier(now) {
  const entries = new Map();
  return {
    now,
    locks: { request: async (_, action) => action() },
    storage: {
      get length() {
        return entries.size;
      },
      key: (index) => [...entries.keys()][index],
      getItem: (key) => entries.get(key),
      setItem: (key, value) => entries.set(key, value),
      removeItem: (key) => entries.delete(key),
    },
  };
}

async function setup() {
  let time = 1900000000;
  const now = () => time;
  const pkg = {
    payload: {
      schemaVersion: 4,
      ...config,
      institution: bytes('c', 32),
      issuer: bytes('d', 20),
      keyEpoch: 1,
      credentialId: bytes('b', 32),
      previousId: ZERO,
      title: '测试证书',
      holderRef: 'TEST',
      holderAddress: holder.address.toLowerCase(),
      validUntil: time + 3600,
    },
    salt: bytes('e', 32),
  };
  const record = {
    commitment: await commitment(pkg, config),
    validUntil: pkg.payload.validUntil,
    issuedBy: pkg.payload.issuer,
    keyEpoch: 1,
    previousId: ZERO,
    revocationKind: 0,
    registeredAt: time,
    replacedBy: ZERO,
  };
  const adapter = {
    snapshot: async () => ({
      record,
      institution: { key: record.issuedBy, epoch: 1, enabled: true },
      query: { blockTimestamp: now(), blockNumber: 1 },
    }),
  };
  const state = verifier(now);
  const create = () => createHolderChallenge(pkg, adapter, config, '测试学校', '入学核验', state);
  const accept = (proof, by = state) => acceptHolderPresentation(pkg, proof, adapter, config, by);
  const sign = async (challenge, wallet = holder) => {
    const { types, domain, message } = await holderSigningPayload(pkg, challenge, config, now());
    delete types.EIP712Domain;
    const signature = await wallet.signTypedData(domain, types, message);
    return { version: 1, challenge, signature };
  };
  return {
    pkg,
    record,
    now,
    state,
    create,
    sign,
    accept,
    advance: (seconds) => {
      time += seconds;
    },
  };
}

test('持有人公钥进入 v4 承诺并保留原 v3 的精确字节域', async () => {
  const { pkg } = await setup();
  const legacy = structuredClone(pkg);
  delete legacy.payload.holderAddress;
  legacy.payload.schemaVersion = 3;
  assert.equal(
    await commitment(legacy, config),
    await saltedHash('ProofPass:v3:', legacy.salt, canonical(legacy.payload)),
  );
  assert.equal(
    await commitment(pkg, config),
    await saltedHash('ProofPass:v4:', pkg.salt, canonical(pkg.payload)),
  );
  const altered = structuredClone(pkg);
  altered.payload.holderAddress = bytes('9', 20);
  assert.notEqual(await commitment(altered, config), await commitment(pkg, config));
  assert.throws(
    () => validatePackage({ ...pkg, payload: { ...pkg.payload, schemaVersion: 3 } }, config),
    /格式/,
  );
  altered.payload.holderAddress = bytes('0', 20);
  assert.throws(() => validatePackage(altered, config), /钱包地址/);
});

test('只有挑战签发浏览器能验收，两个并发请求最多接受一次', async () => {
  const { create, sign, accept, now } = await setup();
  const first = await create();
  assert.notEqual(first.nonce, (await create()).nonce);
  const proof = await sign(first);
  await assert.rejects(accept(proof, verifier(now)), /不属于/);
  const results = await Promise.allSettled([accept(proof), accept(proof)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const report = results.find((r) => r.status === 'fulfilled').value;
  assert.equal(report.holder, '未验证');
  assert.equal(report.school, '未审批');
  assert.equal(report.holderPresentation.address, holder.address.toLowerCase());
  assert.equal(report.holderPresentation.audience, '测试学校');
  await assert.rejects(accept(proof), /已使用/);
});

test('拒绝错误钱包、篡改目的、签名正确但修改的挑战及错误协议域', async () => {
  const { pkg, now, create, sign, accept } = await setup();
  const challenge = await create();
  await assert.rejects(accept(await sign(challenge, Wallet.createRandom())), /钱包不匹配/);
  const proof = await sign(challenge);
  const edited = { ...challenge, purpose: '其他用途' };
  await assert.rejects(accept({ ...proof, challenge: edited }), /钱包不匹配/);
  await assert.rejects(accept(await sign(edited)), /已变更/);
  await assert.rejects(
    holderSigningPayload(pkg, { ...challenge, chainId: 1 }, config, now()),
    /网络/,
  );
  await assert.rejects(
    holderSigningPayload(pkg, { ...challenge, registryAddress: bytes('8', 20) }, config, now()),
    /合约/,
  );
  assert.equal((await accept(proof)).holderPresentation.state, '钱包控制已验证');
});

test('凭证撤销或挑战到期时拒绝，失败不消耗可用挑战', async () => {
  const { record, create, sign, accept, advance } = await setup();
  const proof = await sign(await create());
  record.revocationKind = 1;
  await assert.rejects(accept(proof), /当前凭证无法接受/);
  await assert.rejects(create(), /当前凭证无法发起/);
  record.revocationKind = 0;
  const expiring = await sign(await create());
  assert.ok((await accept(proof)).holderPresentation);
  advance(600);
  await assert.rejects(accept(expiring), /过期/);
});

test('等待消费锁期间工作台会话失效时，挑战保留给新的核验请求', async () => {
  const { create, sign, accept, state } = await setup();
  const proof = await sign(await create());
  const attempted = Promise.withResolvers();
  const unlocked = Promise.withResolvers();
  let current = true;
  const pending = accept(proof, {
    ...state,
    locks: {
      async request(_, action) {
        attempted.resolve();
        await unlocked.promise;
        return action();
      },
    },
    assertCurrent() {
      if (!current) throw new Error('会话已变更');
    },
  });
  await attempted.promise;
  current = false;
  unlocked.resolve();
  await assert.rejects(pending, /会话已变更/);
  assert.ok((await accept(proof)).holderPresentation);
});

test('生成挑战时清除过期与损坏的挑战记录，保留有效记录和其他存储', async () => {
  const { create, sign, accept, state, now } = await setup();
  const prefix = 'proofpass:holder-challenge:v1:';
  const active = await create();
  const entries = {
    expired: `${now()}:${bytes('f', 32)}`,
    unreadable: 'not-a-timestamp',
    invalidDigest: `${now() + 120}:bad-digest`,
    invalidTimestamp: `Infinity:${bytes('f', 32)}`,
  };
  for (const [key, value] of Object.entries(entries)) state.storage.setItem(prefix + key, value);
  state.storage.setItem('unrelated', 'not-a-timestamp');
  await create();
  for (const key of Object.keys(entries))
    assert.equal(state.storage.getItem(prefix + key), undefined);
  assert.equal(state.storage.getItem('unrelated'), 'not-a-timestamp');
  assert.ok((await accept(await sign(active))).holderPresentation);
});
