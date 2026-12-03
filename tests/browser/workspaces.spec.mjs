import { test } from '@playwright/test';
import { checkBaseBrowser } from '../../scripts/browser-check.mjs';
import { checkUpgradeBrowser } from '../../scripts/upgrade-browser-check.mjs';

test('基础版签发、分享、复核与离线教学', async ({ browser }) => {
  await checkBaseBrowser(browser);
});

test('升级版签发、更正、双人治理与独立核验', async ({ browser }) => {
  await checkUpgradeBrowser(browser);
});
