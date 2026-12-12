import assert from 'node:assert/strict';
import test from 'node:test';
import { decideVerification } from '../shared/decision.js';
import { verificationVerdict } from '../shared/commitment.js';
import { evaluateCredential, preparePackage, ZERO } from '../upgrade/protocol.js';
import { buildVerdictChecks, buildVersionTimeline } from '../upgrade/verification.js';

const number = (value) => '0x' + value.toString(16).padStart(64, '0');
const address = (value) => '0x' + value.toString(16).padStart(40, '0');
const config = { chainId: 31337, registryAddress: address(1) };
const pkg = {
  payload: {
    schemaVersion: 4,
    chainId: 31337,
    registryAddress: address(1),
    issuer: address(2),
    institution: number(1),
    keyEpoch: 1,
    credentialId: number(2),
    previousId: ZERO,
    title: '虚构',
    holderRef: 'TEST ONLY',
    holderAddress: address(3),
    validUntil: 200,
  },
  salt: number(3),
};
const prepared = await preparePackage(pkg, config);
function evaluate(
  { record, institution, timestamp = 199, compromisedAfter = 0 } = {},
  data = prepared,
) {
  return evaluateCredential(
    data,
    {
      record: {
        commitment: prepared.digest,
        issuedBy: address(2),
        registeredAt: 100,
        keyEpoch: 1,
        validUntil: 200,
        previousId: ZERO,
        replacedBy: ZERO,
        revocationKind: 0,
        ...record,
      },
      institution: { key: address(2), epoch: 1, enabled: true, ...institution },
      compromisedAfter,
      query: { blockTimestamp: timestamp },
    },
    config,
  );
}

test('Reason order preserves independent failures and institution warnings', () => {
  const result = evaluate({
    record: { revocationKind: 3, validUntil: 199 },
    institution: { enabled: false },
    compromisedAfter: 100,
  });
  assert.deepEqual(result.reasonCodes, [
    'CONTENT_MISMATCH',
    'EMERGENCY_REVOKED',
    'KEY_COMPROMISED',
    'EXPIRED',
    'ORG_DISABLED',
  ]);
  assert.equal(result.canPresent, false);
  assert.equal(buildVerdictChecks(result)[2].state, 'fail');
  assert.match(buildVerdictChecks(result)[2].value, /密钥已失陷/);
});

test('Absent record stops dependent criteria and distinct unknown states fail closed', () => {
  const absent = evaluate({ record: { commitment: ZERO, revocationKind: 99 } });
  assert.equal(absent.facts.content, 'unavailable');
  assert.deepEqual(absent.reasonCodes, ['NOT_REGISTERED']);
  assert.equal(buildVerdictChecks(absent)[0].state, 'info');
  for (const options of [
    { record: { revocationKind: 99 } },
    { institution: { epoch: 0 } },
    { record: { keyEpoch: 2 } },
    { timestamp: undefined, record: { registeredAt: undefined } },
  ]) {
    const report = evaluate(options);
    assert.equal(report.technicalPass, false);
    assert.equal(report.canPresent, false);
    assert.ok(report.reasonCodes.includes('UNKNOWN_STATE'));
  }
});

test('Cutoffs are inclusive and warnings do not prevent an eligible v4 proof', () => {
  assert.equal(evaluate({ compromisedAfter: 101 }).technicalPass, true);
  for (const compromisedAfter of [100, 99])
    assert.equal(evaluate({ compromisedAfter }).reasonCodes[0], 'KEY_COMPROMISED');
  assert.equal(evaluate({ timestamp: 199 }).technicalPass, true);
  for (const timestamp of [200, 201])
    assert.equal(evaluate({ timestamp }).reasonCodes[0], 'EXPIRED');
  const warning = evaluate({ institution: { epoch: 2, key: address(4), enabled: false } });
  assert.deepEqual(warning.reasonCodes, ['ORG_DISABLED', 'KEY_ROTATED']);
  assert.equal(warning.canPresent, true);
  assert.equal(
    decideVerification({ ...warning.facts, holderBinding: 'unbound' }).canPresent,
    false,
  );
});

test('Version navigation and expiry use registry facts even for a mismatched file', async () => {
  const wrong = structuredClone(pkg);
  wrong.payload.previousId = number(12);
  wrong.payload.validUntil = 500;
  const result = evaluate(
    {
      record: { previousId: number(13), replacedBy: number(14), revocationKind: 2 },
    },
    await preparePackage(wrong, config),
  );
  assert.equal(result.facts.content, 'mismatch');
  assert.equal(result.validUntil, 200);
  const targets = [];
  for (const item of buildVersionTimeline(result, (id) => targets.push(id))) item.onSelect?.();
  assert.deepEqual(targets, [number(14), number(13)]);
  assert.equal(
    buildVersionTimeline(evaluate({ record: { revocationKind: 2 } }), () => {})[1].title,
    '未确认后继版本',
  );
});

test('Legacy verdict retains output types and separate warning wording', () => {
  assert.equal(
    verificationVerdict({ integrity: true, active: true, status: '有效' }).verdict,
    'pass',
  );
  assert.equal(
    verificationVerdict({
      integrity: true,
      active: true,
      status: '有效',
      warnings: ['旧密钥'],
    }).verdict,
    'warning',
  );
  assert.match(
    verificationVerdict({ integrity: false, active: false, status: '异常' }).conclusion,
    /异常。凭证内容与登记不匹配/,
  );
});
