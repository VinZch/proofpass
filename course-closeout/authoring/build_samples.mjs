import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { commitment as baseCommitment } from '../../chain/protocol.js';
import { commitment } from '../../upgrade/protocol.js';

const root = new URL('../../', import.meta.url);
const json = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const config = await json('upgrade/config.json');
const baseConfig = await json('chain/config.json');
const source = 'evidence/sepolia-v3-business-acceptance.json';
const evidence = await json(source);
const { control, original, corrected, base } = evidence.syntheticPackages;
assert.equal(config.chainId, 11155111);
assert.equal(config.governanceVersion, 3);
assert.deepEqual(control, await json('evidence/sepolia-v3-governed-control-package.json'));
assert.equal(corrected.payload.previousId, original.payload.credentialId);
assert.equal(await baseCommitment(base, baseConfig), evidence.commitments.base);
for (const [key, sample] of Object.entries({ control, original, corrected }))
  assert.equal(await commitment(sample, config), evidence.commitments[key]);

const edited = structuredClone(control);
edited.payload.title += '（修改）';
assert.notEqual(await commitment(edited, config), evidence.commitments.control);

const sampleDirectory = resolve(process.argv[2] ?? 'course-closeout/samples');
await mkdir(sampleDirectory, { recursive: true });
const samples = [
  ['01-control.json', 'control', control, '独立对照', '匹配', '有效'],
  ['02-title-edited.json', 'control', edited, '人工负例，仅改标题', '不匹配', '有效'],
  ['03-original.json', 'original', original, '原版', '匹配', '已被更正版替代'],
  ['04-corrected.json', 'corrected', corrected, '更正版', '匹配', '已撤销'],
];
async function writeVerified(name, content) {
  const path = join(sampleDirectory, name);
  try {
    await writeFile(path, content, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.equal(await readFile(path, 'utf8'), content, '已有样本内容变化：' + name);
  }
}
const entries = [];
for (const [filename, sourceKey, sample, purpose, content, record] of samples) {
  const text = JSON.stringify(sample, null, 2) + '\n';
  await writeVerified(filename, text);
  const { chainId, registryAddress, schemaVersion, credentialId, validUntil } = sample.payload;
  entries.push({
    filename, source, sourceKey, chainId, registryAddress, schemaVersion, credentialId,
    validUntil, purpose, content, record, sha256: createHash('sha256').update(text).digest('hex'),
  });
}
await writeVerified('index.json', JSON.stringify({
  evidenceDate: '2026-12-12T18:42:29+08:00',
  observedBlock: 12321814,
  synthetic: true,
  samples: entries,
}, null, 2) + '\n');
console.log(sampleDirectory);
