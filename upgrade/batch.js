import { evaluateCredential, preparePackage } from './protocol.js';

export const maxBatchSize = 100;
const maxBytes = 100000;
const encoder = new TextEncoder();

async function prepareInput(input, config) {
  if (typeof input !== 'string' && input?.size > maxBytes)
    throw Object.assign(new Error('文件超过 100 KB'), { code: 'FILE_TOO_LARGE' });
  const text = typeof input === 'string' ? input : await input.text();
  if (encoder.encode(text).length > maxBytes)
    throw Object.assign(new Error('文件超过 100 KB'), { code: 'FILE_TOO_LARGE' });
  return preparePackage(JSON.parse(text), config);
}

export async function verifyMany(inputs, adapter, config, { signal, onProgress } = {}) {
  if (inputs.length > maxBatchSize) throw new RangeError('一批最多 100 份，请分批导入。');
  const results = new Array(inputs.length);
  const valid = [];
  for (const [index, input] of inputs.entries()) {
    try {
      valid.push({ index, prepared: await prepareInput(input, config) });
    } catch (error) {
      results[index] = {
        kind: 'invalid_input',
        code:
          error.code ?? (error instanceof SyntaxError ? 'INVALID_PACKAGE_JSON' : 'INVALID_PACKAGE'),
      };
    }
  }
  if (!valid.length) return results;

  try {
    return await adapter.withReadContext(
      async (context) => {
        const staged = results.slice();
        for (let start = 0; start < valid.length; start += 8) {
          signal?.throwIfAborted();
          const group = valid.slice(start, start + 8);
          const checks = await Promise.allSettled(
            group.map(async ({ index, prepared }) => {
              const { institution, credentialId } = prepared.payload;
              const snapshot = await adapter.readAt(context, institution, credentialId);
              staged[index] = {
                kind: 'evaluated',
                report: evaluateCredential(prepared, snapshot, config),
              };
            }),
          );
          const rejected = checks.find((result) => result.status === 'rejected');
          if (rejected) throw rejected.reason;
          if (!signal?.aborted)
            onProgress?.(Math.min(start + group.length, valid.length), valid.length);
        }
        return staged;
      },
      { signal },
    );
  } catch (error) {
    for (const { index } of valid)
      results[index] = {
        kind: 'unavailable',
        code: signal?.aborted ? 'CANCELLED' : (error.code ?? 'READ_FAILED'),
        retryable: true,
      };
    return results;
  }
}

export function bindBatchPanel($, adapter, config, downloadJson) {
  let active, rows, expires;
  const output = $('batch-result');
  function reset(message) {
    active?.abort();
    active = null;
    rows = null;
    expires = 0;
    output.textContent = message;
    $('batch-cancel').disabled = true;
    $('batch-report').disabled = true;
  }
  $('batch-files').onchange = () => reset('已选择文件，等待查询。');
  $('batch-cancel').onclick = () => reset('已取消批次，暂存结果已清除。');
  $('batch-start').onclick = async () => {
    const files = Array.from($('batch-files').files ?? []);
    reset('请先选择不超过 100 份凭证。');
    if (files.length < 1 || files.length > maxBatchSize) return;
    const controller = new AbortController();
    active = controller;
    $('batch-cancel').disabled = false;
    output.textContent = '检查文件格式与当前部署…';
    try {
      const result = await verifyMany(files, adapter, config, {
        signal: controller.signal,
        onProgress(count, total) {
          if (active === controller)
            output.textContent = `已读取 ${count}/${total}，等待区块复查。`;
        },
      });
      if (active !== controller) return;
      expires = Date.now() + 60000;
      rows = result.map((row, index) => {
        const report = row.kind === 'evaluated' ? row.report : null;
        return {
          row: index + 1,
          filename: files[index].name,
          credentialId: report?.credentialId,
          blockNumber: report?.query.blockNumber,
          blockHash: report?.query.blockHash,
          checkedAt: report?.query.at,
          content: report?.facts.content,
          record: report?.facts.record,
          reasonCodes: report?.reasonCodes ?? [row.code],
          outcome: row.kind,
          verdict: report?.verdict,
          manualReview: !report?.technicalPass,
        };
      });
      output.textContent = rows
        .map((row) =>
          [
            row.row,
            row.filename,
            row.blockNumber ?? '—',
            { evaluated: row.verdict, invalid_input: '输入错误', unavailable: '未完成' }[
              row.outcome
            ],
            row.reasonCodes.join(', '),
          ]
            .filter(Boolean)
            .join(' · '),
        )
        .join('\n');
      $('batch-report').disabled = false;
    } catch (error) {
      if (active === controller) reset('本次查询未完成。' + error.message);
    } finally {
      if (active === controller) {
        active = null;
        $('batch-cancel').disabled = true;
      }
    }
  };
  $('batch-report').onclick = () => {
    if (!rows || Date.now() >= expires) return reset('结果已过期，请重新查询。');
    downloadJson('ProofPass-batch-report.json', rows);
  };
  return () => reset('请在网络可用后重新查询批次。');
}
