import test from 'node:test';
import assert from 'node:assert/strict';
import { id, ZeroHash } from 'ethers';
import { fixture, artifact } from '../scripts/upgrade-fixture.mjs';
import { GovernedAdapter } from '../upgrade/adapter.js';
import { commitment } from '../upgrade/protocol.js';
import { verifyMany } from '../upgrade/batch.js';

test('A batch reuses chain facts, preserves input order, then observes a revocation', async () => {
  const f = await fixture({ seed: true });
  try {
    const { config, contract, orgA, addresses, signers } = f;
    const validUntil = (await f.provider.getBlock('latest')).timestamp + 3600;
    const pkg = {
      payload: {
        schemaVersion: 3,
        chainId: config.chainId,
        registryAddress: config.registryAddress,
        institution: orgA,
        issuer: addresses[3].toLowerCase(),
        keyEpoch: 1,
        credentialId: id('batch-order'),
        previousId: ZeroHash,
        title: 'TEST ONLY',
        holderRef: 'TEST ONLY',
        validUntil,
      },
      salt: id('batch salt'),
    };
    await (
      await contract
        .connect(signers[3])
        .issue(orgA, pkg.payload.credentialId, await commitment(pkg, config), validUntil)
    ).wait();
    const adapter = new GovernedAdapter(config, artifact.abi, { readProvider: f.rpc });
    const original = adapter.call.bind(adapter);
    const calls = [];
    adapter.call = (...args) => {
      calls.push(args[0]);
      return original(...args);
    };
    const good = JSON.stringify(pkg);
    const edited = JSON.stringify({ ...pkg, payload: { ...pkg.payload, title: '改写' } });
    const results = await verifyMany([good, 'x', edited, good], adapter, config);
    assert.deepEqual(
      results.map((value) => value.report?.facts.content ?? value.kind),
      ['match', 'invalid_input', 'mismatch', 'match'],
    );
    assert.deepEqual(calls.sort(), ['compromisedAfter', 'getRecord', 'institutions']);
    assert.equal(results[0].report.query.blockHash, results[2].report.query.blockHash);

    const confirm = adapter.confirmBlock.bind(adapter);
    adapter.confirmBlock = async () => {
      throw Object.assign(new Error('changed'), { code: 'REORG' });
    };
    const discarded = await verifyMany([good, 'x', edited], adapter, config);
    assert.deepEqual(
      discarded.map((row) => row.code),
      ['REORG', 'INVALID_PACKAGE_JSON', 'REORG'],
    );
    assert.ok(discarded.every((row) => !('report' in row)));

    adapter.confirmBlock = confirm;
    const controller = new AbortController();
    const cancelled = await verifyMany([good, 'x'], adapter, config, {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    assert.deepEqual(
      cancelled.map((row) => row.code),
      ['CANCELLED', 'INVALID_PACKAGE_JSON'],
    );

    await (
      await contract.connect(signers[3]).revoke(orgA, pkg.payload.credentialId, id('batch revoke'))
    ).wait();
    const refreshed = await verifyMany([good], adapter, config);
    assert.deepEqual(refreshed[0].report.reasonCodes, ['REVOKED']);
    assert.notEqual(refreshed[0].report.query.blockHash, results[0].report.query.blockHash);
  } finally {
    await f.close();
  }
});

test('Mixed institutions and key epochs retain exact single-record judgments', async () => {
  const f = await fixture({ seed: true });
  try {
    const { config, contract, addresses, signers, orgA, orgB } = f;
    const start = (await f.provider.getBlock('latest')).timestamp;
    const adapter = new GovernedAdapter(config, artifact.abi, { readProvider: f.rpc });
    const reason = id('TEST ONLY mixed state');
    const { verifyPackage } = await import('../upgrade/protocol.js');
    function packageFor(
      name,
      institution,
      issuer,
      keyEpoch,
      previousId = ZeroHash,
      validUntil = start + 120,
    ) {
      return {
        payload: {
          schemaVersion: 3,
          chainId: config.chainId,
          registryAddress: config.registryAddress,
          institution,
          issuer: addresses[issuer].toLowerCase(),
          keyEpoch,
          previousId,
          credentialId: id(name),
          title: 'TEST ONLY ' + name,
          holderRef: 'TEST ONLY',
          validUntil,
        },
        salt: id(name + ':salt'),
      };
    }
    async function register(pkg, actor) {
      const p = pkg.payload;
      await (
        await contract
          .connect(signers[actor])
          .issue(p.institution, p.credentialId, await commitment(pkg, config), p.validUntil)
      ).wait();
    }
    const old = packageFor('old', orgA, 3, 1);
    await register(old, 3);
    const expiresSoon = packageFor('expires', orgB, 4, 1, ZeroHash, start + 15);
    await register(expiresSoon, 4);
    await f.govern(1, orgA, { key: addresses[5] });
    const next = packageFor('next', orgA, 5, 2, old.payload.credentialId);
    await (
      await contract
        .connect(signers[5])
        .correct(
          orgA,
          old.payload.credentialId,
          next.payload.credentialId,
          await commitment(next, config),
          next.payload.validUntil,
          reason,
        )
    ).wait();
    const missing = packageFor('miss', orgB, 4, 1);
    await f.rpc.request({ method: 'evm_increaseTime', params: [16] });
    await f.rpc.request({ method: 'evm_mine', params: [] });
    const inputs = [old, next, expiresSoon, missing];
    const expected = [['REPLACED', 'KEY_ROTATED'], [], ['EXPIRED'], ['NOT_REGISTERED']];
    const single = await Promise.all(inputs.map((pkg) => verifyPackage(pkg, adapter, config)));
    const batch = await verifyMany(
      inputs.map((pkg) => JSON.stringify(pkg)),
      adapter,
      config,
    );
    assert.deepEqual(
      batch.map((row) => row.report.reasonCodes),
      expected,
    );
    const stable = (report) => ({ ...report, query: { ...report.query, at: null } });
    assert.deepEqual(
      batch.map((row) => stable(row.report)),
      single.map(stable),
    );

    const read = adapter.readAt.bind(adapter);
    adapter.readAt = async (...args) => {
      if (args[2] === next.payload.credentialId) throw new Error('RPC timeout');
      return read(...args);
    };
    const unavailable = await verifyMany(
      inputs.map((pkg) => JSON.stringify(pkg)),
      adapter,
      config,
    );
    assert.deepEqual(
      unavailable.map((row) => row.kind),
      inputs.map(() => 'unavailable'),
    );
    assert.ok(unavailable.every((row) => row.retryable && !('report' in row)));
  } finally {
    await f.close();
  }
});
