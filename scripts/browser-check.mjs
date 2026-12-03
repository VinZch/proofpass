import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { launchChromium } from './browser-launcher.mjs';
import { createLocalEvm } from './evm.mjs';
import { BrowserProvider, ContractFactory, keccak256 } from 'ethers';
import assert from 'node:assert/strict';
import { writeTestOutput, testOutputPath } from './evidence.mjs';
import { fileURLToPath } from 'node:url';

export async function checkBaseBrowser(suppliedBrowser) {
  const root = process.cwd(),
    artifact = JSON.parse(fs.readFileSync('artifacts/ProofPassRegistry.json'));
  fs.mkdirSync(path.dirname(testOutputPath('browser-results.json')), { recursive: true });
  const evm = await createLocalEvm({ chainId: 11155111 });
  const rpc = evm.provider;
  const server = http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
      const file = path.resolve(root, '.' + (pathname === '/' ? '/chain/index.html' : pathname));
      if (!file.startsWith(root + path.sep)) throw Error('path');
      res.setHeader(
        'Content-Type',
        {
          '.html': 'text/html',
          '.js': 'text/javascript',
          '.mjs': 'text/javascript',
          '.css': 'text/css',
          '.json': 'application/json',
        }[path.extname(file)] || 'application/octet-stream',
      );
      res.end(fs.readFileSync(file));
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  let browser;
  const contexts = [];
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const provider = new BrowserProvider(rpc),
      admin = await provider.getSigner(0),
      issuer = await provider.getSigner(1);
    const contract = await new ContractFactory(artifact.abi, artifact.bytecode, admin).deploy();
    await contract.waitForDeployment();
    const receipt = await contract.deploymentTransaction().wait();
    await (await contract.setIssuer(await issuer.getAddress(), true)).wait();
    const config = {
      mode: 'testnet',
      chainId: 11155111,
      chainName: 'LOCAL EVM TEST (not Sepolia deployment)',
      registryAddress: (await contract.getAddress()).toLowerCase(),
      deploymentTxHash: receipt.hash,
      runtimeCodeHash: keccak256(await provider.getCode(await contract.getAddress())),
      deploymentStatus: 'deployed',
      maxBlockAgeSeconds: 300,
      policyVersion: 'B-school-demo-1',
      rpcUrl: '/rpc',
    };
    browser = suppliedBrowser || (await launchChromium());
    async function createContext(options) {
      const context = await browser.newContext(options);
      contexts.push(context);
      return context;
    }
    const errors = [];
    let holdReceipt = false;
    let pendingHash;
    async function createSession(address) {
      const ctx = await createContext({
        viewport: { width: 1360, height: 1000 },
        acceptDownloads: true,
      });
      await ctx.exposeBinding('testRPC', async (_, request) => {
        if (['eth_accounts', 'eth_requestAccounts'].includes(request.method)) return [address];
        const result = await rpc.request(request);
        if (holdReceipt && request.method === 'eth_sendTransaction') pendingHash = result;
        return result;
      });
      await ctx.addInitScript(() => {
        const metamask = {
          request: (request) => {
            if (window.rejectWallet && request.method === 'eth_requestAccounts')
              throw Object.assign(new Error('Rejected'), { code: 4001 });
            return window.testRPC(request);
          },
          on: () => {},
        };
        window.ethereum = {
          request: () => Promise.reject(new Error('Wrong injected wallet selected')),
          on: () => {},
        };
        window.addEventListener('eip6963:requestProvider', () =>
          window.dispatchEvent(
            new CustomEvent('eip6963:announceProvider', {
              detail: {
                info: { rdns: 'io.metamask', name: 'MetaMask test double' },
                provider: metamask,
              },
            }),
          ),
        );
      });
      await ctx.route('**/rpc', async (route) => {
        const { method, params, id } = route.request().postDataJSON();
        if (holdReceipt && method === 'eth_getTransactionReceipt' && params[0] === pendingHash) {
          await route.fulfill({ json: { jsonrpc: '2.0', id, result: null } });
          return;
        }
        try {
          const result = await rpc.request({ method, params });
          await route.fulfill({ json: { jsonrpc: '2.0', id, result } });
        } catch (error) {
          await route.fulfill({
            json: { jsonrpc: '2.0', id, error: { code: error.code, message: error.message } },
          });
        }
      });
      await ctx.route('**/chain/config.json', (route) => route.fulfill({ json: config }));
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(base + '/chain/index.html');
      await page.waitForSelector('#startup-panel', { state: 'hidden' });
      return { ctx, page };
    }
    const a = await createSession(await issuer.getAddress());
    await a.page.getByRole('button', { name: '连接测试网钱包' }).click();
    await a.page.waitForFunction(() =>
      document.getElementById('account').textContent.includes('签发方'),
    );
    await a.page.click('#example');
    const draftDownload = a.page.waitForEvent('download', (file) =>
      file.suggestedFilename().endsWith('-draft.json'),
    );
    await a.page.click('#issue');
    await a.page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
    const draft = await draftDownload;
    const draftPackage = JSON.parse(fs.readFileSync(await draft.path(), 'utf8'));
    assert.match(draftPackage.salt, /^0x[0-9a-f]{64}$/);
    await a.page.waitForFunction(() =>
      document.querySelector('#notice').textContent.includes('登记成功'),
    );
    const final = a.page.waitForEvent('download');
    await a.page.click('#export');
    const packagePath = testOutputPath('browser-test-package.json');
    await (await final).saveAs(packagePath);
    assert.equal(JSON.parse(fs.readFileSync(packagePath, 'utf8')).salt, draftPackage.salt);
    await a.page.click('#verify');
    await a.page.waitForSelector('#result[data-verdict="pass"]');
    await a.page.screenshot({ path: testOutputPath('browser-chain-desktop.png'), fullPage: true });
    const b = await createSession(await admin.getAddress());
    await b.page.locator('#import').setInputFiles(packagePath);
    await b.page.waitForFunction(() =>
      document.querySelector('#packageInfo').textContent.includes('凭证编号'),
    );
    await b.page.click('#verify');
    await b.page.waitForSelector('#result[data-verdict="pass"]');
    await a.page.click('#share');
    await a.page.getByRole('img', { name: '核验链接二维码' }).waitFor();
    const shared = await a.page.getByRole('dialog').locator('input').inputValue();
    await a.page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
    const linkPage = await b.ctx.newPage();
    linkPage.on('pageerror', (error) => errors.push(error.message));
    await linkPage.goto(shared);
    await linkPage.waitForSelector('#result[data-verdict="pass"]');
    await b.page.evaluate(() => {
      window.rejectWallet = true;
    });
    await b.page.click('#connect');
    await b.page.waitForFunction(() =>
      document.querySelector('#notice').textContent.includes('已取消钱包请求'),
    );
    assert.equal(await b.page.locator('#result').getAttribute('data-verdict'), 'pass');
    await a.page.locator('#revoke-panel summary').click();
    await a.page.click('#revoke');
    await a.page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
    await a.page.waitForFunction(() =>
      document.querySelector('#notice').textContent.includes('撤销交易已确认'),
    );
    await b.page.click('#verify');
    await b.page.waitForSelector('#result[data-verdict="fail"]');
    assert.match(await b.page.locator('#result').textContent(), /已撤销/);
    await a.page.reload();
    await a.page.waitForSelector('#drafts:visible');
    assert.match(await a.page.locator('#drafts').textContent(), /本机保存的凭证/);
    await a.page.click('#connect');
    await a.page.waitForSelector('#issueForm:visible');
    await a.page.click('#example');
    await a.page.fill('#title', 'TEST ONLY · 浏览器重开恢复');
    holdReceipt = true;
    await a.page.click('#issue');
    await a.page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
    await a.page.waitForFunction(
      () =>
        document.querySelector('#drafts').textContent.includes('待确认凭证') &&
        document.querySelector('#receiptHash').value.startsWith('0x'),
    );
    await a.page.reload();
    await a.page.waitForSelector('#startup-panel', { state: 'hidden' });
    assert.match(await a.page.locator('#drafts').textContent(), /待确认凭证/);
    holdReceipt = false;
    await a.page
      .locator('#drafts li')
      .filter({ hasText: '浏览器重开恢复' })
      .getByRole('button', { name: '查询交易' })
      .click();
    await a.page.waitForFunction(() =>
      document.querySelector('#notice').textContent.includes('登记交易已确认'),
    );
    assert.match(await a.page.locator('#packageInfo').textContent(), /浏览器重开恢复/);
    await b.page.setViewportSize({ width: 390, height: 844 });
    await b.page.screenshot({ path: testOutputPath('browser-chain-mobile.png'), fullPage: true });
    assert.equal(
      await b.page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    const c = await createContext();
    await c.route('**/chain/config.json', (route) =>
      route.fulfill({
        json: {
          ...config,
          registryAddress: null,
          deploymentTxHash: null,
          runtimeCodeHash: null,
          deploymentStatus: 'not-deployed',
        },
      }),
    );
    const undeployed = await c.newPage();
    await undeployed.goto(base + '/chain/index.html');
    await undeployed.getByRole('button', { name: '连接测试网钱包' }).click();
    await undeployed.waitForFunction(() =>
      document.getElementById('notice').textContent.includes('尚未配置'),
    );
    assert.ok((await undeployed.locator('#deployment').textContent()).includes('尚未配置'));
    const offline = await c.newPage();
    offline.on('pageerror', (e) => errors.push(e.message));
    await offline.goto('file://' + root + '/ProofPass_跨校证书核验实验室.html');
    await offline.waitForFunction(() =>
      document.getElementById('credentialCard').textContent.includes('DEMO-'),
    );
    await offline.locator('#grantBtn').click();
    await offline.locator('#verifyBtn').click();
    await offline.waitForFunction(() =>
      document.getElementById('mainResult').textContent.includes('持有人未验证'),
    );
    await offline.screenshot({ path: testOutputPath('browser-offline.png'), fullPage: true });
    await offline.locator('[data-tab="hashlab"]').click();
    await offline
      .locator('#originalFile')
      .setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('abc') });
    await offline
      .locator('#comparedFile')
      .setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('abc') });
    await offline.waitForFunction(() =>
      document.getElementById('fileResult').textContent.includes('指纹一致'),
    );
    assert.equal(
      await offline.locator('#originalHash').textContent(),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    await offline
      .locator('#comparedFile')
      .setInputFiles({ name: 'changed.txt', mimeType: 'text/plain', buffer: Buffer.from('abcd') });
    await offline.waitForFunction(() =>
      document.getElementById('fileResult').textContent.includes('指纹不一致'),
    );
    await offline.locator('[data-tab="governance"]').click();
    await offline.locator('#rehashChainBtn').click();
    await offline.waitForFunction(() =>
      document.getElementById('chainState').textContent.includes('历史已重写'),
    );
    await offline.locator('#auditChainBtn').click();
    await offline.waitForFunction(
      () => document.getElementById('chainState').textContent === '校验通过',
    );

    assert.deepEqual(errors, []);
    writeTestOutput('browser-results.json', {
      at: new Date().toISOString(),
      browser: await browser.version(),
      environment:
        'headless Chrome + local Hardhat EDR, config intercepted only by this test; NOT public testnet',
      checks: [
        'wallet role',
        'issue receipt + download',
        'technical verification with holder unverified',
        'second browser context imports and queries',
        'revocation visible across contexts',
        '390px no horizontal overflow',
        'unconfigured production page refuses writes',
        'offline file:// real Web Crypto',
        'file SHA-256 known vector, equal and unequal comparison',
        'rewrite-all-history counterexample remains structurally valid',
      ],
      pageErrors: errors,
    });
    console.log(
      'Browser checks passed; outputs written to artifacts/test-output/ (not evidence/).',
    );
  } finally {
    try {
      if (suppliedBrowser) await Promise.all(contexts.map((context) => context.close()));
      else await browser?.close();
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await evm.disconnect();
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await checkBaseBrowser();
