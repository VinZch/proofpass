import test from 'node:test';
import assert from 'node:assert/strict';
import { random32, validatePackage } from '../chain/protocol.js';
import { credentialDrafts, recoverDraft } from '../shared/drafts.js';
import { packageLink, packageFromLink } from '../shared/share.js';

const config = { chainId: 11155111, registryAddress: '0x' + '1'.repeat(40) };
const sample = () => ({
  payload: {
    schemaVersion: 2,
    ...config,
    issuer: '0x' + '2'.repeat(40),
    credentialId: random32(),
    title: '示例证书 📄',
    category: '竞赛获奖',
    level: '高级',
    holderRef: '虚构代号',
    validUntil: 2100000000,
  },
  salt: random32(),
});
function drawer() {
  const saved = new Map();
  return {
    get length() {
      return saved.size;
    },
    key: (i) => [...saved.keys()][i],
    getItem: (key) => saved.get(key),
    setItem: (key, value) => saved.set(key, value),
  };
}

test('钱包批准前保存盐，广播后刷新按同一哈希只读恢复', async () => {
  const pkg = sample();
  const storage = drawer();
  const drafts = credentialDrafts(config, validatePackage, () => storage);
  drafts.prepare(pkg);
  assert.deepEqual(drafts.entries()[0].pkg, pkg);
  const transactionHash = random32();
  drafts.progress(pkg, { transactionHash, state: '已广播' });
  const next = credentialDrafts(config, validatePackage, () => storage);
  const [entry] = next.entries();
  assert.equal(entry.state, 'pending');
  assert.equal(entry.txHash, transactionHash);
  const outcome = await recoverDraft(
    entry,
    next,
    {
      async checkTransaction(hash, sender) {
        assert.equal(hash, transactionHash);
        assert.equal(sender, pkg.payload.issuer);
        return { transactionHash, confirmed: true, receiptStatus: '0x1' };
      },
    },
    () => assert.fail('已确认回执时无需再查询记录'),
  );
  assert.equal(outcome.pkg.salt, pkg.salt);
  assert.equal(next.entries()[0].state, 'confirmed');
});

test('关闭页面前未取得哈希时仍能凭原草稿恢复登记', async () => {
  const pkg = sample();
  const drafts = credentialDrafts(config, validatePackage, () => storage);
  const storage = drawer();
  drafts.prepare(pkg);
  const result = await recoverDraft(drafts.entries()[0], drafts, {}, (value) => {
    assert.deepEqual(value, pkg);
    return { integrity: '匹配', verdict: 'warning' };
  });
  assert.equal(result.pkg.salt, pkg.salt);
  assert.equal(drafts.entries()[0].state, 'confirmed');
});

test('浏览器无法持久化草稿时签发准备失败', () => {
  const drafts = credentialDrafts(config, validatePackage, () => ({
    getItem() {
      return null;
    },
    setItem() {
      throw new Error('quota exceeded');
    },
  }));
  assert.throws(() => drafts.prepare(sample()), /交易尚未发送/);
});

test('分享链接支持 Unicode，凭证数据仅位于 fragment', () => {
  const pkg = sample();
  const href = 'https://example.test/proofpass/chain/#verify-panel';
  const result = new URL(packageLink({ ...pkg, receipt: { privateNote: '未分享' } }, href));
  assert.equal(result.search, '');
  assert.match(result.hash, /^#pkg=[-\w]+$/);
  assert.deepEqual(packageFromLink(result.href), pkg);
});
