import fs from 'node:fs';
import { writeTestOutput, testOutputPath } from './evidence.mjs';
import assert from 'node:assert/strict';
import { launchChromium } from './browser-launcher.mjs';
import { startDemo } from './upgrade-demo.mjs';
import { fileURLToPath } from 'node:url';
import { Wallet } from 'ethers';

async function checkHolderPresentation(browser, verifier, origin, credential, holder) {
  const file = (name, data) => ({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  });
  async function download(page, button) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator(button).click(),
    ]);
    return JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  }
  const context = await browser.newContext();
  try {
    await verifier.locator('#holder-proof > summary').click();
    await verifier.fill('#holder-audience', 'TEST ONLY · 接收学校');
    await verifier.fill('#holder-purpose', 'TEST ONLY · 技能核验');
    const challenge = await download(verifier, '#holder-create-challenge');
    assert.equal(challenge.holder, holder.address.toLowerCase());
    const calls = [];
    let signingWallet = Wallet.createRandom();
    await context.exposeFunction('testHolderWallet', ({ method, params }) => {
      calls.push(method);
      if (method === 'eth_requestAccounts') return [holder.address];
      if (method === 'eth_chainId') return '0x7a69';
      assert.equal(method, 'eth_signTypedData_v4');
      assert.equal(params[0], holder.address);
      const { types, domain, message } = JSON.parse(params[1]);
      delete types.EIP712Domain;
      return signingWallet.signTypedData(domain, types, message);
    });
    await context.addInitScript(() => {
      window.ethereum = { request: (payload) => window.testHolderWallet(payload) };
    });
    const presenter = await context.newPage();
    await presenter.goto(origin + '/upgrade/');
    await presenter.locator('#startup-panel').waitFor({ state: 'hidden' });
    await presenter.locator('#import').setInputFiles(file('credential.json', credential));
    await presenter.locator('#holder-proof > summary').click();
    await presenter
      .locator('#holder-challenge-file')
      .setInputFiles(file('challenge.json', challenge));
    let wrongSignatureDownloads = 0;
    const countDownload = () => wrongSignatureDownloads++;
    presenter.on('download', countDownload);
    await presenter.locator('#holder-sign').click();
    await presenter.locator('#status.error').filter({ hasText: '持有人钱包不匹配' }).waitFor();
    assert.equal(wrongSignatureDownloads, 0);
    presenter.off('download', countDownload);
    signingWallet = holder;
    const proof = await download(presenter, '#holder-sign');
    assert.deepEqual(calls.slice(-3), [
      'eth_requestAccounts',
      'eth_chainId',
      'eth_signTypedData_v4',
    ]);
    const sameOrigin = await verifier.context().newPage();
    await sameOrigin.goto(origin + '/upgrade/');
    await sameOrigin.locator('#startup-panel').waitFor({ state: 'hidden' });
    await sameOrigin.locator('#import').setInputFiles(file('credential.json', credential));
    await sameOrigin.locator('#holder-proof > summary').click();
    const reviewers = [verifier, sameOrigin];
    await Promise.all(
      reviewers.map((page) =>
        page.locator('#holder-presentation-file').setInputFiles(file('proof.json', proof)),
      ),
    );
    await Promise.all(reviewers.map((page) => page.locator('#holder-accept').click()));
    const won = '持有人钱包控制已验证，挑战已使用。';
    const states = await Promise.all(
      reviewers.map(async (page) => {
        const accepted = page.getByText(won, { exact: true });
        const replay = page.locator('#status.error').filter({ hasText: '挑战已使用' });
        await accepted.or(replay).waitFor();
        return accepted.isVisible();
      }),
    );
    assert.equal(states.filter(Boolean).length, 1);
    const winner = reviewers[states.indexOf(true)];
    await winner.bringToFront();
    const report = await download(winner, '#report');
    assert.equal(report.holderPresentation.address, challenge.holder);
    assert.equal(report.holder, '未验证');
    assert.equal(report.school, '未审批');
    await winner.screenshot({
      path: testOutputPath('upgrade-holder-presentation.png'),
      fullPage: true,
    });
    await sameOrigin.close();
    const desktop = verifier.viewportSize();
    await verifier.setViewportSize({ width: 390, height: 844 });
    assert.ok(await verifier.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await verifier.locator('#holder-proof').screenshot({
      path: testOutputPath('upgrade-holder-presentation-mobile.png'),
    });
    await verifier.setViewportSize(desktop);
    await verifier.locator('#holder-accept').click();
    await verifier.locator('#status.error').filter({ hasText: '挑战已使用' }).waitFor();
  } finally {
    await context.close();
  }
}

async function closeProposalDetails(page) {
  const drawer = page.locator('#proposal-drawer');
  await drawer.waitFor({ state: 'visible' });
  await page.locator('#close-proposal-drawer').click();
  await drawer.waitFor({ state: 'hidden' });
  await page.locator('#proposal-drawer-backdrop').waitFor({ state: 'hidden' });
}

export async function checkUpgradeBrowser(suppliedBrowser) {
  const demo = await startDemo(0);
  let browser;
  const checks = [],
    errors = [];
  const ok = (name, value) => {
    assert.ok(value, name);
    checks.push(name);
  };
  try {
    browser = suppliedBrowser || (await launchChromium());
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } }),
      page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(demo.origin + '/upgrade/');
    const idle = async () => {
      await page.waitForFunction(() => document.getElementById('connect').disabled === false);
    };
    const account = async (n) => {
      await page.selectOption('#account', demo.f.addresses[n].toLowerCase());
      await idle();
    };
    const click = async (id) => {
      await page.click('#' + id);
      if (['issue', 'propose', 'approve', 'cancel', 'revoke'].includes(id))
        await page.locator('dialog[open]').getByRole('button', { name: '确认' }).click();
      if (id === 'read-proposal') await page.locator('#proposal-summary > strong').waitFor();
      if (id === 'verify') await page.locator('#verdict[data-verdict]').waitFor();
      if (['query', 'previous', 'next'].includes(id))
        await page.locator('#history-result > dl').waitFor();
      await idle();
      ok(
        id + ' 操作未报错',
        !(await page.locator('#status').evaluate((el) => el.classList.contains('error'))),
      );
    };
    const tab = async (name) => page.locator(`[data-tab="${name}"]`).click();
    const packageDownload = async () => {
      const promise = page.waitForEvent('download');
      await page.click('#download');
      const file = await promise;
      return JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
    };
    await page.waitForFunction(() =>
      document.querySelector('#role').textContent.includes('签发方'),
    );
    await idle();
    ok(
      '清楚标明本机链而非 Sepolia',
      (await page.locator('#network').textContent()).includes('31337'),
    );
    await tab('credentials');
    await page.fill('#title', 'TEST ONLY · 技能证书');
    await page.fill('#holder', '虚构学员001');
    await click('issue');
    ok(
      '页面签发并核验有效',
      (await page.locator('#verdict').getAttribute('data-verdict')) === 'pass',
    );
    const first = await packageDownload();
    const holder = Wallet.createRandom();
    await tab('credentials');
    await page.fill('#title', 'TEST ONLY · 持有人钱包凭证');
    await page.fill('#holder-address', holder.address);
    await click('issue');
    const bound = await packageDownload();
    ok('新凭证保存签发方绑定的持有人钱包', bound.payload.schemaVersion === 4);
    await checkHolderPresentation(browser, page, demo.origin, bound, holder);
    ok('跨浏览器完成 EIP-712 出示，重放拒绝', true);
    await tab('credentials');
    await page.fill('#holder-address', '');
    await page.selectOption('#operation', 'correct');
    await page.fill('#old-id', first.payload.credentialId);
    await page.fill('#correction-reason', 'TEST ONLY 更正标题');
    await page.fill('#title', 'TEST ONLY · 更正版');
    await click('issue');
    const next = await packageDownload();
    ok('更正版下载包含前版编号', next.payload.previousId === first.payload.credentialId);
    await tab('history');
    await page.locator('#record-lookup > summary').click();
    await click('query');
    await click('previous');
    ok(
      '上一版显示已替代',
      (await page.locator('#history-result').textContent()).includes('已被更正版替代'),
    );
    await click('next');
    ok('下一版返回新版编号', (await page.inputValue('#history-id')) === next.payload.credentialId);
    await tab('governance');
    await account(0);
    await page.selectOption('#action', '1');
    await page.fill('#new-key', demo.f.addresses[5]);
    await page.fill('#reason', 'TEST ONLY 正常密钥轮换');
    await click('propose');
    ok('一票时执行按钮不可用', await page.locator('#execute').isDisabled());
    const rotationProposal = await page.inputValue('#proposal-id');
    assert.match(await page.locator('#proposal-summary').textContent(), /1 \/ 2/);
    assert.equal(await page.locator('#approve').isDisabled(), true);
    await closeProposalDetails(page);
    await account(1);
    await click('read-proposal');
    await page.keyboard.press('Escape');
    await page.locator('#proposal-drawer').waitFor({ state: 'hidden' });
    await page.locator('#proposal-drawer-backdrop').waitFor({ state: 'hidden' });
    assert.equal(
      await page.locator('#read-proposal').evaluate((button) => button === document.activeElement),
      true,
    );
    await click('read-proposal');
    assert.match(
      await page.locator('#proposal-summary').textContent(),
      new RegExp('#' + rotationProposal),
    );
    await click('approve');
    assert.match(await page.locator('#proposal-summary').textContent(), /已执行/);
    await closeProposalDetails(page);
    await page.screenshot({
      path: testOutputPath('upgrade-browser-governance.png'),
      fullPage: true,
    });
    ok('轮换后机构显示密钥 v2', (await page.locator('#org-state').textContent()).includes('v2'));
    await account(3);
    await tab('credentials');
    ok('已退役签发密钥的签发按钮不可用', await page.locator('#issue').isDisabled());
    await account(5);
    await tab('history');
    await click('verify');
    ok(
      '密钥轮换后的历史凭证显示需注意',
      (await page.locator('#verdict').getAttribute('data-verdict')) === 'warning',
    );
    await tab('governance');
    await account(0);
    await page.selectOption('#action', '2');
    await page.selectOption('#enabled', 'false');
    await page.fill('#reason', 'TEST ONLY 停用');
    await click('propose');
    const disableProposal = await page.inputValue('#proposal-id');
    assert.match(await page.locator('#proposal-summary').textContent(), /1 \/ 2/);
    assert.equal(await page.locator('#approve').isDisabled(), true);
    await closeProposalDetails(page);
    await account(1);
    await click('read-proposal');
    assert.match(
      await page.locator('#proposal-summary').textContent(),
      new RegExp('#' + disableProposal),
    );
    await click('approve');
    assert.match(await page.locator('#proposal-summary').textContent(), /已执行/);
    await closeProposalDetails(page);
    await page.selectOption('#action', '3');
    await page.fill('#emergency-id', next.payload.credentialId);
    await page.fill('#reason', 'TEST ONLY 紧急撤销');
    await click('propose');
    const emergencyProposal = await page.inputValue('#proposal-id');
    assert.match(await page.locator('#proposal-summary').textContent(), /1 \/ 2/);
    assert.equal(await page.locator('#approve').isDisabled(), true);
    await closeProposalDetails(page);
    await account(0);
    await click('read-proposal');
    assert.match(
      await page.locator('#proposal-summary').textContent(),
      new RegExp('#' + emergencyProposal),
    );
    await click('approve');
    assert.match(await page.locator('#proposal-summary').textContent(), /已执行/);
    await closeProposalDetails(page);
    const second = await browser.newContext({ viewport: { width: 1280, height: 1000 } }),
      review = await second.newPage();
    review.on('pageerror', (e) => errors.push(e.message));
    await review.goto(demo.origin + '/upgrade/');
    await review.waitForFunction(
      () =>
        document.getElementById('startup-panel').hidden &&
        !document.getElementById('connect').disabled,
    );
    await review.locator('#import').setInputFiles({
      name: 'v3.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(next)),
    });
    await review.waitForFunction(() => !document.getElementById('verify').disabled);
    await review.click('#verify');
    await review.waitForFunction(() =>
      document.getElementById('verdict').textContent.includes('已紧急撤销'),
    );
    ok('第二浏览器导入后读取紧急撤销状态', true);
    await review.screenshot({ path: testOutputPath('upgrade-browser-verify.png'), fullPage: true });
    const bad = structuredClone(next);
    bad.payload.title = '篡改标题';
    await review.locator('#import').setInputFiles({
      name: 'bad.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(bad)),
    });
    await review.waitForFunction(() => !document.getElementById('verify').disabled);
    await review.click('#verify');
    await review.waitForFunction(() =>
      document.getElementById('verdict').textContent.includes('不匹配'),
    );
    ok('页面识别内容篡改', true);
    await page.setViewportSize({ width: 390, height: 844 });
    await tab('history');
    await page.screenshot({ path: testOutputPath('upgrade-browser-mobile.png'), fullPage: true });
    ok(
      '390px 页面没有横向溢出',
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    );
    await page.setViewportSize({ width: 320, height: 720 });
    ok(
      '320px 核验页无横向溢出',
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    ok(
      '1440px 核验页无横向溢出',
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    );
    const pending = await context.newPage();
    const notDeployed = {
      ...JSON.parse(fs.readFileSync('upgrade/config.json', 'utf8')),
      deploymentStatus: 'not-deployed',
      registryAddress: null,
      deploymentTxHash: null,
      runtimeCodeHash: null,
    };
    await pending.route('**/upgrade/config.json', (r) =>
      r.fulfill({ contentType: 'application/json', body: JSON.stringify(notDeployed) }),
    );
    await pending.goto(demo.origin + '/upgrade/');
    await pending.waitForSelector('#setup:visible');
    ok(
      '未部署入口明确显示本机启动方法',
      (await pending.locator('#network').textContent()).includes('尚未部署'),
    );
    await pending.screenshot({
      path: testOutputPath('upgrade-browser-pending.png'),
      fullPage: true,
    });
    const blocked = await fetch(demo.origin + '/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://untrusted.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_accounts', params: [] }),
    });
    ok('本机 RPC 拒绝外站 Origin', blocked.status === 403);
    const portal = await context.newPage();
    portal.on('pageerror', (e) => errors.push(e.message));
    await portal.goto(
      new URL('../ProofPass_跨校证书核验实验室.html', import.meta.url).href + '#upgrade-lab',
    );
    await portal.waitForSelector('#upgrade-lab.active');
    ok(
      '原网页可直接打开机构工作台',
      (await portal.locator('#upgrade-lab a').first().getAttribute('href')).endsWith('upgrade/'),
    );
    await portal.setViewportSize({ width: 390, height: 844 });
    ok(
      '原网页升级入口窄屏无横向溢出',
      await portal.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    );
    ok('没有浏览器脚本异常', errors.length === 0);
    writeTestOutput('upgrade-browser-results.json', {
      at: new Date().toISOString(),
      mode: 'local-evm',
      chainId: 31337,
      publicTestnetDeployed: false,
      checks: checks.map((name) => ({ name, passed: true })),
      count: checks.length,
      errors,
    });
    console.log(JSON.stringify({ passed: checks.length, errors }));
  } catch (e) {
    console.error(e);
    throw e;
  } finally {
    if (!suppliedBrowser) await browser?.close();
    await demo.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await checkUpgradeBrowser();
