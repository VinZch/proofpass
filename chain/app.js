import { TestnetContractAdapter } from './adapters.js';
import { random32, commitment, validatePackage, verifyPackage } from './protocol.js';
import { credentialDrafts, recoverDraft } from '../shared/drafts.js';
import {
  confirmAction,
  credentialDrop,
  downloadJson,
  fields,
  renderDrafts,
  renderVerdict,
  walletDiscovery,
} from '../shared/ui.js';
import { packageFromLink, requireSameWorkspace, sharePackage } from '../shared/share.js';

const $ = (id) => document.getElementById(id);
const { config, abi } = window.proofPassStartup;
const selectWallet = walletDiscovery();
const drafts = credentialDrafts(config, validatePackage);
let pkg = null;
let account = null;
let role = '';
let report = null;
let resultExpires = 0;
const history = [];
let busy = false;

const notice = (message) => {
  $('notice').textContent = message;
};
function fileName(value, draft = false) {
  return 'ProofPass-' + value.payload.credentialId.slice(2, 12) + (draft ? '-draft.json' : '.json');
}
function refreshDrafts() {
  renderDrafts(
    $('drafts'),
    drafts,
    (value) => downloadJson(fileName(value, !value.receipt), value),
    (entry) =>
      run(null, async () => {
        const result = await recoverDraft(entry, drafts, adapter, (value) =>
          verifyPackage(value, adapter, config),
        );
        showPackage(result.pkg);
        refreshDrafts();
        notice(result.message);
      }),
  );
}
function updateControls() {
  $('verify').disabled = $('export').disabled = $('share').disabled = !pkg;
  $('report').disabled = !report;
  $('write-panel').hidden = !role.includes('签发方') && !role.includes('管理员');
  $('issueForm').hidden = !role.includes('签发方');
  $('admin-panel').hidden = !role.includes('管理员');
  $('revoke-panel').hidden = !role.includes('签发方') || !pkg || pkg.payload.issuer !== account;
}
function invalidate(message = '尚未核验') {
  clearDetails();
  report = null;
  resultExpires = 0;
  delete $('result').dataset.verdict;
  $('result').textContent = message;
  $('result-age').textContent = '';
  updateControls();
}
function showPackage(value) {
  pkg = value;
  invalidate();
  const p = pkg.payload;
  $('packageInfo').replaceChildren(
    fields([
      ['证书', p.title],
      ['凭证编号', p.credentialId],
      ['签发方', p.issuer],
      ['有效至', new Date(p.validUntil * 1000).toLocaleString()],
      ['凭证文件', pkg.receipt ? '已附交易记录' : '待查询登记状态'],
    ]),
  );
}
function renderHistory() {
  const latest = history.at(-1);
  $('transactions').textContent = JSON.stringify(history, null, 2);
  $('transaction-state').replaceChildren(
    fields([
      ['状态', latest.state],
      ['交易哈希', latest.transactionHash],
      ['区块', latest.blockNumber],
      ['最终性', latest.finality],
    ]),
  );
}
$('copy-transactions').onclick = () =>
  run($('copy-transactions'), async () => {
    await navigator.clipboard.writeText($('transactions').textContent);
    notice('交易技术详情已复制。');
  });
const adapter = new TestnetContractAdapter(config, abi, {
  onProgress(entry) {
    history.push(entry);
    renderHistory();
    if (entry.transactionHash) $('receiptHash').value = entry.transactionHash;
  },
});
async function run(button, work) {
  if (busy) return;
  busy = true;
  const label = button?.textContent;
  if (button) {
    button.disabled = true;
    button.classList.add('processing');
    button.textContent = '处理中…';
  }
  try {
    await work();
  } catch (error) {
    notice(error.code === 4001 ? '已取消钱包请求。' : error.message);
  } finally {
    busy = false;
    if (button) {
      button.disabled = false;
      button.classList.remove('processing');
      button.textContent = label;
    }
    updateControls();
  }
}
const observedWallets = new WeakSet();
$('connect').onclick = () =>
  run($('connect'), async () => {
    if (config.deploymentStatus !== 'deployed') await adapter.getDeploymentInfo();
    const wallet = await selectWallet();
    if (!wallet)
      throw new Error(
        '未找到钱包。请在当前浏览器的扩展菜单中检查 MetaMask 是否已启用并允许访问本站，刷新页面后再点「连接钱包」。仅核验无需钱包。',
      );
    account = null;
    role = '';
    $('account').textContent = '正在连接钱包…';
    adapter.wallet = wallet;
    if (!observedWallets.has(wallet)) {
      observedWallets.add(wallet);
      for (const event of ['accountsChanged', 'chainChanged', 'disconnect']) {
        wallet.on?.(event, () => {
          if (adapter.wallet !== wallet) return;
          account = null;
          role = '';
          $('account').textContent = '钱包状态已变化，请重新连接';
          updateControls();
        });
      }
    }
    try {
      account = await adapter.connect();
      const connected = account;
      const accountRole = await adapter.role(account);
      if (account !== connected) throw new Error('账户已变化，请重新连接');
      role = accountRole;
      $('account').textContent = account + ' / ' + role;
      notice('钱包已连接。');
    } catch (error) {
      account = null;
      role = '';
      $('account').textContent = '未连接 · 可导入查询';
      throw error;
    }
  });
$('issueForm').onsubmit = (event) => {
  event.preventDefault();
  run($('issue'), async () => {
    if (!account || !role.includes('签发方')) throw new Error('请连接已授权的签发钱包');
    const next = {
      payload: {
        schemaVersion: 2,
        chainId: config.chainId,
        registryAddress: config.registryAddress.toLowerCase(),
        issuer: account,
        credentialId: random32(),
        title: $('title').value.trim(),
        category: $('category').value,
        level: $('level').value,
        holderRef: $('holder').value.trim(),
        validUntil: Math.floor(Date.parse($('expiry').value + 'T23:59:59') / 1000),
      },
      salt: random32(),
    };
    if (next.payload.validUntil <= Date.now() / 1000) throw new Error('有效期须晚于当前时间');
    const digest = await commitment(next, config);
    drafts.prepare(next);
    refreshDrafts();
    if (
      !(await confirmAction(
        '保存草稿并登记',
        '草稿已存入浏览器。确认会先下载含盐的草稿文件，再打开钱包。',
      ))
    ) {
      notice('草稿已保存，登记尚未发送。');
      return;
    }
    downloadJson(fileName(next, true), next);
    let storageFailed = false;
    try {
      next.receipt = await adapter.issue(
        next.payload.issuer,
        next.payload.credentialId,
        digest,
        next.payload.validUntil,
        (entry) => {
          try {
            drafts.progress(next, entry);
            refreshDrafts();
          } catch {
            storageFailed = true;
          }
        },
      );
    } catch (error) {
      if (storageFailed) error.message += '。请保留已下载的草稿。';
      throw error;
    }
    showPackage(next);
    downloadJson(fileName(next), next);
    notice('登记成功，凭证文件可下载。');
  });
};
async function verify() {
  invalidate('正在查询最新区块…');
  if (!pkg) throw new Error('请先导入凭证');
  try {
    const result = await verifyPackage(pkg, adapter, config);
    report = result;
    resultExpires = Date.now() + 60000;
    renderVerdict($('result'), result, [
      [
        '内容',
        { match: '匹配', mismatch: '不匹配', unavailable: '无可比记录' }[result.facts.content],
      ],
      ['记录', result.status === 'Active' ? '有效' : result.status],
      ['查询区块', result.query.blockNumber],
    ]);
    const detail = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '技术详情';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(result, null, 2);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'secondary';
    copy.textContent = '复制 JSON';
    copy.onclick = () =>
      run(copy, async () => {
        await navigator.clipboard.writeText(pre.textContent);
        notice('核验技术详情已复制。');
      });
    detail.append(summary, copy, pre);
    $('result').after(detail);
    detail.id = 'report-details';
    notice('核验已完成。');
  } catch (error) {
    invalidate('本次核验未完成，请重新查询。');
    throw error;
  }
}
function clearDetails() {
  $('report-details')?.remove();
}
const handleFile = (file) =>
  run(null, async () => {
    clearDetails();
    pkg = null;
    $('packageInfo').textContent = '正在读取凭证';
    invalidate('正在读取凭证');
    try {
      if (file.size > 100000) throw new Error('凭证文件超过 100 KB');
      const value = JSON.parse(await file.text());
      validatePackage(value, config);
      showPackage(value);
      notice('凭证已导入，点击查询最新链上状态。');
    } catch (error) {
      $('packageInfo').textContent = '凭证导入失败';
      invalidate('凭证导入失败');
      throw error;
    } finally {
      $('import').value = '';
    }
  });
$('import').onchange = () => {
  const file = $('import').files[0];
  if (file) handleFile(file);
};
const dropZone = $('drop-package');
credentialDrop(dropZone, handleFile);
dropZone.addEventListener('dragenter', () => dropZone.classList.add('is-dragging'));
dropZone.addEventListener('dragleave', (event) => {
  if (!dropZone.contains?.(event.relatedTarget)) dropZone.classList.remove('is-dragging');
});
dropZone.addEventListener('drop', () => dropZone.classList.remove('is-dragging'));
$('open-link').onclick = () =>
  run($('open-link'), async () => {
    const value = requireSameWorkspace($('package-link').value.trim());
    validatePackage(value, config);
    showPackage(value);
    await verify();
  });
$('verify').onclick = () => run($('verify'), verify);
$('export').onclick = () => pkg && downloadJson(fileName(pkg, !pkg.receipt), pkg);
$('share').onclick = () => pkg && sharePackage(pkg);
$('report').onclick = () => {
  if (Date.now() >= resultExpires || navigator.onLine === false)
    return invalidate('查询已失效，请查询最新链上状态。');
  if (report) downloadJson('ProofPass-verification.json', report);
};
$('lookup').onclick = () =>
  run($('lookup'), async () => {
    const result = $('lookup-result');
    result.textContent = '正在查询登记…';
    try {
      const record = await adapter.getRecord(
        $('lookup-issuer').value.trim().toLowerCase(),
        $('lookup-id').value.trim().toLowerCase(),
      );
      const state = !record.exists
        ? '未登记'
        : record.revoked
          ? '已撤销'
          : record.validUntil <= record.blockTimestamp
            ? '已过期'
            : '有效';
      result.replaceChildren(
        fields([
          ['记录', state],
          ['签发方', record.issuerEnabled ? '启用' : '停用'],
          ['查询区块', record.query.blockNumber],
          ['内容完整性', '导入凭证文件后可核验'],
        ]),
      );
    } catch (error) {
      result.textContent = '登记查询未完成。';
      throw error;
    }
  });
$('revoke').onclick = () =>
  run($('revoke'), async () => {
    if (!pkg || account !== pkg.payload.issuer) throw new Error('请连接原签发钱包');
    const { title, credentialId, issuer } = pkg.payload;
    if (!(await confirmAction('撤销凭证', `${title} · ${credentialId}。撤销后不可恢复。`))) return;
    await adapter.revoke(issuer, credentialId);
    invalidate('凭证已撤销，可重新查询。');
    notice('撤销交易已确认。');
  });
for (const [id, enabled] of [
  ['enable', true],
  ['disable', false],
]) {
  $(id).onclick = () =>
    run($(id), async () => {
      if (!account || !role.includes('管理员')) throw new Error('请连接管理员钱包');
      await adapter.setIssuer($('issuerAddress').value.trim().toLowerCase(), enabled, account);
      invalidate('签发方状态已变化，请重新查询。');
      notice('签发权限已更新。');
    });
}
$('receipt').onclick = () =>
  run($('receipt'), async () => {
    const receipt = await adapter.checkTransaction($('receiptHash').value.trim().toLowerCase());
    history.push(receipt);
    renderHistory();
    notice('交易状态：' + receipt.state);
  });
$('example').onclick = () => {
  $('title').value = 'TEST ONLY · 高校创新设计挑战赛';
  $('holder').value = '学生甲';
};
const address = config.registryAddress;
$('network').textContent =
  `${config.chainName} · ${config.chainId} · ${address ? address.slice(0, 6) + '…' + address.slice(-4) : '合约未配置'}`;
$('network').title = address || '';
$('copy-network').hidden = !address;
$('copy-network').onclick = () =>
  run($('copy-network'), async () => {
    await navigator.clipboard.writeText(address);
    notice('合约地址已复制。');
  });
const expiry = new Date();
expiry.setFullYear(expiry.getFullYear() + 1);
expiry.setMinutes(expiry.getMinutes() - expiry.getTimezoneOffset());
$('expiry').value = expiry.toISOString().slice(0, 10);
$('timezone').textContent = `（${Intl.DateTimeFormat().resolvedOptions().timeZone} 23:59）`;
const refreshNetwork = async () => {
  if (config.deploymentStatus !== 'deployed') {
    $('deployment').textContent = '尚未配置合约';
    return;
  }
  try {
    await adapter.getDeploymentInfo();
    const block = await adapter.latestBlock();
    $('deployment').textContent = `网络正常 · 区块 ${Number(block.number)}`;
    $('deployment').dataset.verdict = 'pass';
  } catch {
    $('deployment').textContent = '网络状态待确认';
    $('deployment').dataset.verdict = 'warning';
  }
};
function openFragment() {
  if (!location.hash.startsWith('#pkg=')) return;
  run(null, async () => {
    const value = packageFromLink();
    validatePackage(value, config);
    showPackage(value);
    window.history.replaceState(null, '', '#verify-panel');
    await verify();
  });
}
window.addEventListener('hashchange', openFragment);
window.addEventListener('offline', () => invalidate('网络离线，请联网后重新查询。'));
window.addEventListener('storage', refreshDrafts);
setInterval(() => {
  if (!resultExpires) return;
  const seconds = Math.ceil((resultExpires - Date.now()) / 1000);
  if (seconds <= 0) invalidate('查询结果已过期，点击“查询最新链上状态”重新核验。');
  else $('result-age').textContent = `结果将在 ${seconds} 秒后过期`;
}, 1000);

const themeButton = $('theme-toggle');
function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  if (document.documentElement) document.documentElement.dataset.theme = mode;
  if (themeButton)
    themeButton.setAttribute('aria-label', mode === 'light' ? '切换为暗夜主题' : '切换为晨光主题');
}
try {
  applyTheme(localStorage.getItem('proofpass:theme'));
} catch {
  applyTheme('dark');
}
if (themeButton) {
  themeButton.onclick = () => {
    const next = document.documentElement?.dataset.theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    try {
      localStorage.setItem('proofpass:theme', next);
    } catch {}
  };
}

updateControls();
refreshDrafts();
void refreshNetwork();
setInterval(refreshNetwork, 60000);
notice('导入凭证即可核验，签发人可连接钱包。');
openFragment();
