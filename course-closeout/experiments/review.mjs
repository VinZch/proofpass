import { fields, renderVerdict } from '../../shared/ui.js';
import { centralRegistry } from './central-registry.mjs';
import { GovernedAdapter } from '../../upgrade/adapter.js';
import { verifyPackage } from '../../upgrade/protocol.js';

const $ = (id) => document.getElementById(id);
const json = async (field) => JSON.parse(await $(field).files[0].text());
$('flow').onchange = () => {
  $('central').hidden = $('central').disabled = $('flow').value !== 'B';
  $('status').textContent = '';
};
$('review').onsubmit = async (event) => {
  event.preventDefault();
  $('verify').disabled = true;
  $('flow').disabled = true;
  $('status').textContent = '正在读取登记与核对材料…';
  try {
    const pkg = await json('credential');
    let result;
    const b = $('flow').value === 'B';
    if (b) {
      const trustedIssuers = await json('issuers');
      const records = await json('records');
      const registry = centralRegistry({ ...records, trustedIssuers });
      result = await registry.verify(pkg, Math.floor(Date.now() / 1000));
      if (result.kind !== 'evaluated') throw new Error('签发来源不在可信登记名录。');
    } else {
      const get = async (file) => {
        const response = await fetch('../../upgrade/' + file, { cache: 'no-store' });
        if (!response.ok) throw new Error('无法读取本机治理配置。');
        return response.json();
      };
      const [config, abi] = await Promise.all([get('config.json'), get('abi.json')]);
      if (config.mode !== 'local-evm' || location.hostname !== '127.0.0.1')
        throw new Error('流程 C 请从本机演练服务打开此页。');
      result = await verifyPackage(pkg, new GovernedAdapter(config, abi), config);
    }
    const recordLabels = {
      active: '有效', absent: '未登记', revoked: '已撤销', replaced: '已替代',
      emergency_revoked: '已紧急撤销', unknown: '待复核',
    };
    renderVerdict($('status'), result, [
      ['凭证编号', result.credentialId],
      ['内容', { match: '匹配', mismatch: '不匹配', unavailable: '待核对' }[result.facts.content]],
      ['登记', recordLabels[result.facts.record]],
      ['持有人身份', '待人工核对'],
      ['接收学校认可', '待人工审批'],
    ]);
    if (result.query) $('status').append(fields([['治理查询区块', result.query.blockNumber]]));
  } catch (error) {
    $('status').textContent = error.message;
  } finally {
    $('verify').disabled = false;
    $('flow').disabled = false;
  }
};
