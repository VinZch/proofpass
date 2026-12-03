import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonical,
  commitment,
  random32,
  validatePackage,
  verifyPackage,
} from '../chain/protocol.js';
const config = { chainId: 11155111, registryAddress: '0x' + '1'.repeat(40) };
const pkg = () => ({
  payload: {
    schemaVersion: 2,
    chainId: 11155111,
    registryAddress: config.registryAddress,
    issuer: '0x' + '2'.repeat(40),
    credentialId: random32(),
    title: '测试',
    category: '竞赛获奖',
    level: '省级一等奖',
    holderRef: '虚构甲',
    validUntil: 2000000000,
  },
  salt: random32(),
});
test('字段重排、嵌套排序、数字与 Unicode 边界', async () => {
  const a = pkg(),
    b = structuredClone(a);
  b.payload = Object.fromEntries(Object.entries(a.payload).reverse());
  assert.equal(await commitment(a, config), await commitment(b, config));
  assert.equal(canonical({ z: { b: 2, a: 1 }, a: [2, 1] }), '{"a":[2,1],"z":{"a":1,"b":2}}');
  assert.throws(() => canonical(NaN));
  assert.throws(() => canonical(1.2));
  assert.throws(() => canonical('\ud800'));
});
test('修改载荷或盐导致承诺不同；拒绝假合约及多余字段', async () => {
  const a = pkg(),
    digest = await commitment(a, config);
  a.payload.title += 'x';
  assert.notEqual(await commitment(a, config), digest);
  a.payload.title = '测试';
  a.salt = random32();
  assert.notEqual(await commitment(a, config), digest);
  a.payload.registryAddress = '0x' + '3'.repeat(40);
  assert.throws(() => validatePackage(a, config));
  a.payload.registryAddress = config.registryAddress;
  a.payload.extra = true;
  assert.throws(() => validatePackage(a, config));
});
test('完整性、撤销、过期、未登记分别判断；身份未认证不得通过', async () => {
  const p = pkg();
  const r = {
    exists: true,
    commitment: await commitment(p, config),
    validUntil: p.payload.validUntil,
    blockTimestamp: 1900000000,
    revoked: false,
    query: { blockNumber: 1 },
  };
  r.issuerEnabled = true;
  const adapter = { getRecord: async () => r };
  let result = await verifyPackage(p, adapter, config);
  assert.equal(result.technicalPass, true);
  assert.equal(result.holder, '未验证');
  r.revoked = true;
  assert.equal((await verifyPackage(p, adapter, config)).technicalPass, false);
  r.revoked = false;
  r.blockTimestamp = 2000000000;
  assert.equal((await verifyPackage(p, adapter, config)).status, '已过期');
  r.exists = false;
  assert.equal((await verifyPackage(p, adapter, config)).status, '未登记');
});
