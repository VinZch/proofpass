import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { id, ZeroHash } from 'ethers';
import { fixture, artifact } from '../../scripts/upgrade-fixture.mjs';
import { writeTestOutput } from '../../scripts/evidence.mjs';
import { GovernedAdapter } from '../../upgrade/adapter.js';
import { canonical, commitment as commitmentV2 } from '../../chain/protocol.js';
import { commitment, verifyPackage as verifyGoverned } from '../../upgrade/protocol.js';
import { centralRegistry, newIssuer, signPackage } from './central-registry.mjs';

export async function runStudy() {
  const runId = randomUUID();
  const f = await fixture({ seed: true });
  try {
    const { config, orgA, signers, addresses, contract } = f;
    const adapter = new GovernedAdapter(config, artifact.abi, { readProvider: f.rpc });
    const confirmedTime = (await f.provider.getBlock('latest')).timestamp;
    const centralSigner = await newIssuer();
    const untrusted = await newIssuer();
    const trustedIssuers = { 'institution-A': centralSigner.publicKey };
    const central = centralRegistry({ trustedIssuers, records: {}, organizations: { 'institution-A': true } });
    const pairs = [];
    const event = (caseType, variant, flow, details) => ({
      caseId: 'SIM-' + caseType, variant, flow, runId, evidence: 'local_technical_simulation',
      humanDisposition: null, ...details,
    });

    function buildGoverned(data, salt) {
      return {
        payload: {
          schemaVersion: 3, chainId: config.chainId, registryAddress: config.registryAddress,
          institution: orgA, issuer: addresses[3].toLowerCase(), keyEpoch: 1,
          credentialId: data.credentialId, previousId: ZeroHash,
          title: data.title + ' / ' + data.level, holderRef: data.holderRef, validUntil: data.validUntil,
        }, salt,
      };
    }
    async function issue(caseType, variant) {
      const data = {
        issuer: 'institution-A', credentialId: id(caseType + variant),
        title: caseType === '01' && variant === 'A' ? '虚构创新竞赛' : '虚构职业技能',
        level: '省级一等奖', holderRef: 'TEST ONLY 学生甲', validUntil: confirmedTime + 3600,
      };
      const salt = id('salt:' + caseType + variant);
      const pkg = await signPackage(data, salt, centralSigner.privateKey);
      const snapshot = central.snapshot();
      snapshot.records[data.issuer + ':' + data.credentialId] = { data, salt, status: 'active' };
      const registry = centralRegistry({ trustedIssuers, ...snapshot });
      const governed = buildGoverned(data, salt);
      await (await contract.connect(signers[3]).issue(orgA, data.credentialId,
        await commitment(governed, config), data.validUntil)).wait();
      return { data, salt, pkg, governed, registry };
    }

    async function compare(caseType, variant, pair, expected) {
      const b = await pair.registry.verify(pair.pkg, confirmedTime);
      const c = await verifyGoverned(pair.governed, adapter, config);
      const [expectContent, expectRecord, expectPass] = expected;
      assert.deepEqual([b.facts.content, b.facts.record, b.technicalPass], expected);
      assert.deepEqual([c.facts.content, c.facts.record, c.technicalPass], [
        expectContent, expectRecord, expectPass,
      ]);
      pairs.push(event(caseType, variant, 'B', {
        facts: b.facts, reasonCodes: b.reasonCodes, technicalPass: b.technicalPass,
      }), event(caseType, variant, 'C', {
        facts: c.facts, reasonCodes: c.reasonCodes, technicalPass: c.technicalPass, query: c.query,
      }));
    }

    await compare('01','A', await issue('01','A'), ['match','active',true]);
    const reordered = await issue('01','B');
    for (const [pkg, field] of [[reordered.pkg, 'data'], [reordered.governed, 'payload']])
      pkg[field] = Object.fromEntries(Object.entries(pkg[field]).reverse());
    await compare('01','B', reordered, ['match','active',true]);

    const edited = await issue('02','A');
    edited.pkg.data = { ...edited.data, level: '特等奖' };
    edited.governed = buildGoverned(edited.pkg.data, edited.salt);
    const baseConfig = { chainId: 31337, registryAddress: config.registryAddress };
    const base = {
      payload: { ...edited.governed.payload, schemaVersion: 2, category: '竞赛获奖',
        title: edited.data.title, level: edited.data.level },
      salt: edited.salt,
    };
    for (const key of ['institution','previousId','keyEpoch']) delete base.payload[key];
    assert.notEqual(await commitmentV2(base, baseConfig), await commitmentV2({
      ...base, payload: { ...base.payload, level: '特等奖' },
    }, baseConfig));
    await compare('02','A', edited, ['mismatch','active',false]);

    const badSalt = await issue('02','B');
    badSalt.pkg.salt = badSalt.governed.salt = id('alternate salt');
    await compare('02','B', badSalt, ['mismatch','active',false]);

    const unauthorized = await issue('03','A');
    const forged = await signPackage(unauthorized.data, unauthorized.salt, untrusted.privateKey);
    const badSource = await unauthorized.registry.verify(forged, confirmedTime);
    assert.equal(badSource.technicalPass, false);
    await assert.rejects(contract.connect(signers[7]).issue(
      orgA, id('unauthorized'), id('untrusted digest'), unauthorized.data.validUntil,
    ));
    pairs.push(event('03','A','B',{ technicalPass: false, reasonCodes: badSource.reasonCodes }),
      event('03','A','C',{ technicalPass: false, stage: 'unauthorized issuer cannot register' }));

    const stranger = await issue('03','B');
    const invalidSource = { ...stranger.pkg, data: { ...stranger.data, issuer: 'untrusted' } };
    const invalidTarget = { ...stranger.governed, payload: { ...stranger.governed.payload, registryAddress: addresses[7].toLowerCase() } };
    assert.equal((await stranger.registry.verify(invalidSource, confirmedTime)).code, 'UNTRUSTED_ISSUER');
    await assert.rejects(verifyGoverned(invalidTarget, adapter, config), /不匹配/);
    pairs.push(event('03','B','B',{ technicalPass: false, code: 'UNTRUSTED_ISSUER' }),
      event('03','B','C',{ technicalPass: false, code: 'CONFIGURATION_MISMATCH' }));

    const revoked = await issue('05','A');
    async function revoke() {
      revoked.registry.revoke('registry-admin', revoked.data.issuer, revoked.data.credentialId);
      await (await contract.connect(signers[3]).revoke(orgA, revoked.data.credentialId, id('TEST ONLY revoke'))).wait();
    }
    await revoke();
    await compare('05','A', revoked, ['match','revoked',false]);
    assert.throws(() => revoked.registry.revoke('registry-admin', revoked.data.issuer, revoked.data.credentialId));
    await assert.rejects(contract.connect(signers[3]).revoke(orgA, revoked.data.credentialId, id('repeat revoke')));
    pairs.push(event('05','B','B',{ repeatedWriteRejected: true }),
      event('05','B','C',{ repeatedWriteRejected: true }));

    // Capture equivalent scope and data at each authorization checkpoint.
    revoked.registry.setEnabled('registry-admin', revoked.data.issuer, false);
    const disable = await f.proposal(2, orgA, { enabled: false });
    const oneVote = await adapter.proposal(disable, addresses[0].toLowerCase());
    assert.equal(oneVote.approvals, 1);
    assert.equal((await adapter.institution(orgA)).institution.enabled, true);
    await (await contract.connect(signers[1]).approveAndExecute(disable)).wait();
    const twoVotes = await adapter.proposal(disable, addresses[1].toLowerCase());
    assert.equal(twoVotes.executed, true);
    assert.equal((await adapter.institution(orgA)).institution.enabled, false);
    assert.throws(() => revoked.registry.setEnabled('registry-admin', revoked.data.issuer, false));
    await assert.rejects(f.proposal(2, orgA, { enabled: false }));
    const centralSnapshot = revoked.registry.snapshot();
    const recovered = centralRegistry({ ...JSON.parse(JSON.stringify(centralSnapshot)), trustedIssuers });
    assert.equal((await recovered.verify(revoked.pkg, confirmedTime)).facts.institution, 'disabled');

    const output = {
      runId, at: new Date().toISOString(), mode: '本机纯技术模拟，无参与者，无工时估计',
      chain: { chainId: config.chainId, address: config.registryAddress },
      runInputs: createHash('sha256').update(canonical(revoked.data)).digest('hex'),
      taskEvents: pairs, humanObservations: [],
      governance: { singleAdmin: centralSnapshot.events, oneVote, twoVotes,
        secondUnavailable: { B: '管理员一人可停用', C: '第一票后仍启用，待第二位治理成员批准' },
        duplicateRejected: true,
      },
      unmeasured: ['流程 A 真实渠道', 'SIM-04A/B', 'SIM-06A/B', 'SIM-07A/B', 'SIM-08A/B 的参与者任务'],
    };
    writeTestOutput('study/current.json', output);
    writeTestOutput('study/trusted-public-keys.json', trustedIssuers);
    writeTestOutput('study/central-records.json', centralSnapshot);
    writeTestOutput('study/central-practice-package.json', revoked.pkg);
    return output;
  } finally {
    await f.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = await runStudy();
  console.log(JSON.stringify({ runId: output.runId, events: output.taskEvents.length, human: 0 }));
}
