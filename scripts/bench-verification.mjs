import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { arch, cpus, platform } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { id, ZeroHash } from 'ethers';
import { GovernedAdapter } from '../upgrade/adapter.js';
import { commitment, verifyPackage } from '../upgrade/protocol.js';
import { verifyMany } from '../upgrade/batch.js';
import { fixture, artifact } from './upgrade-fixture.mjs';
import { writeTestOutput } from './evidence.mjs';

const latencyMs = Number(process.env.PROOFPASS_BENCH_DELAY ?? 0);
const rounds = Number(process.env.PROOFPASS_BENCH_ROUNDS ?? 30);
assert.ok(Number.isSafeInteger(rounds) && rounds >= 1);
assert.ok(Number.isSafeInteger(latencyMs) && latencyMs >= 0);
const f = await fixture({ seed: true });
try {
  const { config, contract, orgA, signers, addresses } = f;
  const end = (await f.provider.getBlock('latest')).timestamp + 3600;
  const samples = [];
  for (let i = 0; i < 100; i++) {
    const credentialId = id('benchmark credential ' + i);
    const pkg = {
      payload: {
        schemaVersion: 3,
        chainId: config.chainId,
        registryAddress: config.registryAddress,
        institution: orgA,
        issuer: addresses[3].toLowerCase(),
        keyEpoch: 1,
        credentialId,
        previousId: ZeroHash,
        title: '虚构基准样本 ' + i,
        holderRef: 'TEST ONLY',
        validUntil: end,
      },
      salt: id('benchmark salt ' + i),
    };
    await (
      await contract
        .connect(signers[3])
        .issue(orgA, credentialId, await commitment(pkg, config), end)
    ).wait();
    if (i >= 80 && i < 90)
      await (
        await contract.connect(signers[3]).revoke(orgA, credentialId, id('TEST ONLY revocation'))
      ).wait();
    if (i >= 90) pkg.payload.title += '（修改）';
    samples.push(pkg);
  }

  const calls = {};
  const tracked = () => ({
    async request(request) {
      calls[request.method] = (calls[request.method] ?? 0) + 1;
      if (latencyMs) await setTimeout(latencyMs);
      return f.rpc.request(request);
    },
  });
  const adapter = new GovernedAdapter(config, artifact.abi, {
    readProvider: tracked(),
    secondaryProvider: tracked(),
  });
  await adapter.getDeploymentInfo({ cache: true });
  const groups = {
    A: async (packages) => {
      const results = [];
      for (const pkg of packages) results.push(await verifyPackage(pkg, adapter, config));
      return results;
    },
    B: async (packages) => {
      const results = [];
      for (let i = 0; i < packages.length; i += 8)
        results.push(
          ...(await Promise.all(
            packages.slice(i, i + 8).map((pkg) => verifyPackage(pkg, adapter, config)),
          )),
        );
      return results;
    },
    C: async (packages) => {
      const rows = await verifyMany(
        packages.map((pkg) => JSON.stringify(pkg)),
        adapter,
        config,
      );
      return rows.map((row) => {
        assert.equal(row.kind, 'evaluated', row.code);
        return row.report;
      });
    },
  };
  const stable = (results) =>
    results.map(({ query: { at: _at, ...query }, ...report }) => ({ ...report, query }));
  const results = [];
  const failures = [];
  for (const size of [1, 10, 100]) {
    const packages = samples.slice(0, size);
    const expected = stable(await groups.A(packages));
    const data = Object.fromEntries(Object.keys(groups).map((group) => [group, []]));
    assert.equal(expected.filter((value) => value.technicalPass).length, Math.min(size, 80));
    assert.equal(
      expected.filter((value) => value.reasonCodes.includes('REVOKED')).length,
      size === 100 ? 10 : 0,
    );
    assert.equal(
      expected.filter((value) => value.reasonCodes.includes('CONTENT_MISMATCH')).length,
      size === 100 ? 10 : 0,
    );
    for (let round = -3; round < rounds; round++) {
      const order = [...'ABC'].map((_, index) => 'ABC'[(index + round + 3) % 3]);
      for (const group of order) {
        for (const method in calls) delete calls[method];
        const start = performance.now();
        try {
          const observed = await groups[group](packages);
          const elapsedMs = performance.now() - start;
          assert.deepEqual(stable(observed), expected);
          if (round >= 0) data[group].push({ round, elapsedMs, calls: { ...calls } });
        } catch (error) {
          failures.push({ size, group, round, message: error.message.slice(0, 700) });
        }
      }
    }
    const summary = Object.fromEntries(
      Object.entries(data).map(([group, entries]) => {
        const times = entries.map((value) => value.elapsedMs).sort((a, b) => a - b);
        const middle = Math.floor(times.length / 2);
        return [
          group,
          {
            medianMs: times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2,
            p95Ms: times[Math.ceil(times.length * 0.95) - 1],
            minMs: times[0],
            maxMs: times.at(-1),
            success: times.length,
            denominator: rounds,
            rpcCalls: entries[0]?.calls,
          },
        ];
      }),
    );
    results.push({ size, summary, runs: data });
    console.log(size, JSON.stringify(summary));
  }
  writeTestOutput(`bench/verification-${latencyMs}ms.json`, {
    at: new Date().toISOString(),
    sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    sourceDirty: Boolean(
      execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim(),
    ),
    runtime: process.version,
    hardware: { model: cpus()[0].model, cores: cpus().length, platform: platform(), arch: arch() },
    latencyMs,
    rounds,
    rpcSource: 'two instrumented providers backed by the same local EVM',
    inputSha256: createHash('sha256').update(JSON.stringify(samples)).digest('hex'),
    groups: { A: '逐张顺序', B: '逐张读取，每组八张', C: '共享区块，每组八张' },
    failures,
    results,
  });
  assert.equal(failures.length, 0, '存在错误或不可用结果，见报告');
} finally {
  await f.close();
}
