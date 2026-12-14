import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('钱包延迟加载、缺失后重试和多钱包选择', async ({ page }) => {
  const source = await readFile(new URL('../../shared/ui.js', import.meta.url), 'utf8');
  await page.addScriptTag({
    type: 'module',
    content: source + '\nwindow.discover = walletDiscovery;',
  });
  await page.waitForFunction(() => typeof window.discover === 'function');
  const results = await page.evaluate(async () => {
    const select = window.discover();
    window.ethereum = {};
    const missing = await select();
    const first = { request: () => {} };
    setTimeout(() => {
      window.ethereum = first;
    }, 50);
    const legacy = await select();
    delete window.ethereum;
    const announce = (name, provider) =>
      window.dispatchEvent(
        new CustomEvent('eip6963:announceProvider', {
          detail: { info: { name }, provider },
        }),
      );
    const second = { request: () => {} };
    window.addEventListener(
      'eip6963:requestProvider',
      () => {
        setTimeout(() => announce('Second', second), 50);
      },
      { once: true },
    );
    const late = await select();
    announce('First', first);
    const choice = select();
    document.querySelector('dialog button').click();
    return [missing === undefined, legacy === first, late === second, (await choice) === second];
  });
  expect(results).toEqual([true, true, true, true]);
});
