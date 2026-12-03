import fs from 'node:fs';
import { writeTestOutput, testOutputPath } from './evidence.mjs';
import assert from 'node:assert/strict';
import { launchChromium } from './browser-launcher.mjs';
import { startDemo } from './upgrade-demo.mjs';
import { fileURLToPath } from 'node:url';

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
        await page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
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
    await tab('credentials');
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
    await account(1);
    await click('read-proposal');
    await click('approve');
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
    await account(1);
    await click('read-proposal');
    await click('approve');
    await page.selectOption('#action', '3');
    await page.fill('#emergency-id', next.payload.credentialId);
    await page.fill('#reason', 'TEST ONLY 紧急撤销');
    await click('propose');
    await account(0);
    await click('read-proposal');
    await click('approve');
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
