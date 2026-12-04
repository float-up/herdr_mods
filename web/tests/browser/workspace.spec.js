import { test, expect } from '@playwright/test';

test('real Chrome: login, fullscreen/keyboard lock, terminal input, credit, reconnect and exit gate', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let transport;
  await page.routeWebSocket('**/ws', route => { transport = route; route.connectToServer(); });
  let socketCount = 0; page.on('websocket', () => socketCount++);
  await page.goto('/');
  await expect(page.locator('#workspace')).toBeHidden();
  await expect(page.locator('#gate-message')).toContainText('普通窗口模式不可用');
  expect(socketCount).toBe(0);
  await page.locator('#key').fill('wrong-key'); await page.getByRole('button', { name: '验证密钥' }).click();
  await expect(page.locator('#gate-message')).toContainText('密钥不正确');
  await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click();
  await page.locator('#enter').click();
  await expect(page.locator('#workspace')).toBeVisible();
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await expect(page.locator('.xterm-screen')).toContainText('HERDR_WEB_TEST_READY');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('hello-web'); await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-screen')).toContainText('REPLY:hello-web');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${mod}+f`);
  await expect(page.getByRole('textbox', { name: '在终端中查找' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: '在终端中查找' })).toBeHidden();
  await page.keyboard.press(`${mod}+k`); await expect(page.locator('#picker')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.type('burst'); await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-screen')).toContainText('BURST_COMPLETE', { timeout: 20000 });
  await page.screenshot({ path: '../artifacts/herdr-web-workspace.png' });
  const previousSockets = socketCount;
  await transport.close({ code: 1011, reason: 'Test interrupted connection' });
  await expect.poll(() => socketCount).toBeGreaterThan(previousSockets);
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.locator('#workspace')).toBeHidden();
  await expect(page.locator('#gate-message')).toContainText('已退出全屏');
  await page.locator('#enter').click();
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  expect(socketCount).toBeGreaterThanOrEqual(2);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('after-reconnect'); await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-screen')).toContainText('REPLY:after-reconnect');
  // All clicks in one browser turn force old attach replies to arrive after selection changed.
  await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('#tabs button')];
    tabs[1].click(); tabs[0].click(); tabs[1].click();
  });
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await expect(page.locator('.xterm-screen')).toContainText('SECOND_TERMINAL');
  await page.getByRole('tab', { name: 'Split view' }).click();
  await expect(page.locator('.pane-state')).toHaveText(['LIVE', 'LIVE']);
  await page.locator('.xterm-helper-textarea').nth(1).focus();
  await page.keyboard.type('split-input'); await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-screen').nth(1)).toContainText('SECOND:split-input');
  await page.locator('#logout').click(); await expect(page.locator('#login-form')).toBeVisible();
  expect(errors).toEqual([]);
});

test('keyboard lock rejection never connects to core', async ({ page }) => {
  await page.addInitScript(() => { navigator.keyboard.lock = async () => { throw new Error('test permission denial'); }; });
  let sockets = 0; page.on('websocket', () => sockets++);
  await page.goto('/');
  await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click(); await page.locator('#enter').click();
  await expect(page.locator('#workspace')).toBeHidden(); expect(sockets).toBe(0);
});
