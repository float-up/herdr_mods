import { test, expect } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('/test/reset-login-quota');
});

test('real Chrome: login, fullscreen/keyboard lock, terminal input, credit, reconnect and exit gate', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let transport;
  await page.routeWebSocket(/\/ws(?:\?|$)/, route => { transport = route; route.connectToServer(); });
  let socketCount = 0; page.on('websocket', () => socketCount++);
  await page.goto('/');
  await expect(page.locator('#workspace')).toBeHidden();
  await expect(page.locator('#gate-message')).toContainText('受限模式');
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

test('sidebar resizes and persists; agents group, collapse and navigate by Space', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click(); await page.locator('#enter').click();
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await expect(page.locator('.agent-group')).toHaveCount(2);
  const group = page.locator('.agent-group').filter({ has: page.locator('.group-name', { hasText: 'Design review' }) });
  await expect(group.locator('.agent')).toHaveCount(1);
  await group.locator('.agent-group-header').click();
  await expect(group.locator('.agent')).toBeHidden();
  await group.locator('.agent-group-header').click();
  await group.locator('.agent').click();
  await expect(page.locator('#spaces .selected')).toContainText('Design review');
  await expect(page.locator('.xterm-screen')).toContainText('DESIGN_REVIEW_READY');
  const width = await page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width);
  const drag = async (selector, dx, dy) => {
    const box = await page.locator(selector).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 12 }); await page.mouse.up();
  };
  await drag('#sidebar-resize', 90, 0);
  await expect.poll(() => page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width)).toBeCloseTo(width + 90, 0);
  const height = await page.locator('#spaces-section').evaluate(el => el.getBoundingClientRect().height);
  await drag('#sidebar-split', 0, -65);
  await expect.poll(() => page.locator('#spaces-section').evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(height - 50);
  await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('after-resize'); await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-screen')).toContainText('DESIGN:after-resize');
  const saved = await page.evaluate(() => localStorage.getItem('herdr-web.sidebar.v1'));
  await page.screenshot({ path: '../artifacts/herdr-web-sidebar-redesign.png' });
  await page.reload(); await page.locator('#enter').click();
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await expect.poll(() => page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width)).toBeCloseTo(width + 90, 0);
  expect(await page.evaluate(() => localStorage.getItem('herdr-web.sidebar.v1'))).toBe(saved);
  await page.locator('#sidebar-resize').dblclick();
  await expect.poll(() => page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width)).toBe(264);
  await page.setViewportSize({ width: 850, height: 600 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '../artifacts/herdr-web-sidebar-narrow.png' });
  expect(errors).toEqual([]);
});

test('Files editing, conflict protection, code/file search and Git Changes use the real core', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/'); await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click(); await page.locator('#enter').click();
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await page.locator('#open-file-search').click();
  await expect(page.locator('.search-results .search-result')).toHaveCount(0);
  await page.getByRole('textbox', { name: '搜索关键词' }).fill('example');
  await page.getByRole('textbox', { name: '搜索关键词' }).press('Enter');
  await expect(page.locator('.search-result').first()).toContainText('example.js');
  await page.locator('.search-result').first().click();
  await expect(page.locator('.cm-content')).toContainText('search_needle');
  const editor = page.locator('.cm-content');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await editor.click(); await page.keyboard.press(`${mod}+End`); await page.keyboard.press('End'); await page.keyboard.type('\n// browser edit');
  await expect(page.locator('.file-path')).toContainText('●');
  await page.locator('[data-action=save]').click(); await expect(page.locator('.file-path')).not.toContainText('●');
  await page.locator('[data-action=find]').click(); await expect(page.locator('.cm-search')).toBeVisible(); await page.keyboard.press('Escape');
  const fullPath = await page.locator('.file-path').textContent();
  const { writeFile } = await import('node:fs/promises');
  await writeFile(fullPath, '// external change\nconst greeting = "search_needle";\n');
  await editor.click(); await page.keyboard.press(`${mod}+End`); await page.keyboard.type('\n// conflict edit');
  await page.locator('[data-action=save]').click(); await expect(page.locator('.file-alert')).toContainText('外部修改');
  await page.getByRole('button', { name: '强制覆盖', exact: true }).click(); await expect(page.locator('.file-alert')).toBeHidden();
  await page.locator('[data-action=blame]').click(); await expect(page.locator('.file-info')).not.toContainText('正在读取');
  await page.locator('#open-search').click();
  await page.getByRole('textbox', { name: '搜索关键词' }).fill('search_needle'); await page.getByRole('textbox', { name: '搜索关键词' }).press('Enter');
  await expect(page.locator('.search-group')).toContainText('example.js');
  await expect(page.locator('.search-result mark')).toContainText('search_needle');
  await page.getByRole('textbox', { name: '搜索关键词' }).fill(''); await expect(page.locator('.search-result')).toHaveCount(0);
  await page.locator('.search-close').click();
  await page.locator('#open-changes').click();
  await expect(page.locator('.change-group')).toHaveCount(2);
  await page.locator('.change-file').filter({ hasText: 'example.js' }).click(); await expect(page.locator('.diff-row.added').first()).toBeVisible();
  await page.locator('.changes-mode').selectOption('branch'); await expect(page.locator('.changes-base')).toHaveValue('main');
  await page.locator('.hide-untracked').check(); await expect(page.locator('.change-file')).toHaveCount(1);
  await page.locator('.change-file').click(); await expect(page.locator('.diff-row.added').first()).toBeVisible();
  await page.screenshot({ path: '../artifacts/herdr-web-features.png' });
  expect(errors).toEqual([]);
});

test('notes save on editor close, survive reopen and retain files after removal', async ({ page }) => {
  await page.goto('/'); await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click(); await page.locator('#enter').click(); await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await page.locator('#open-notes').click(); await page.locator('.notes-new').click();
  await page.getByRole('textbox', { name: '便签内容' }).fill('Browser note\nRemember this task');
  await page.keyboard.press('Escape'); await expect(page.locator('.note-edit')).toBeHidden();
  await expect(page.locator('.note-card')).toContainText('Browser note');
  await page.keyboard.press('Escape'); await expect(page.locator('#notes-dialog')).toBeHidden();
  await page.locator('#open-notes').click(); await expect(page.locator('.note-card')).toContainText('Remember this task');
  const folder = await page.locator('.notes-message').textContent();
  await page.locator('.note-card').click(); await page.locator('.note-remove').click(); await page.locator('.confirm-remove').click();
  await expect(page.locator('.note-card')).toHaveCount(0);
  const { readdir, readFile } = await import('node:fs/promises');
  const names = await readdir(folder); expect(names.length).toBeGreaterThan(0);
  expect(await readFile(`${folder}/${names[0]}`, 'utf8')).toContain('Remember this task');
});

test('limited mobile layout does not require keyboard lock and preserves browser shortcuts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 Mobile Safari' });
    if (navigator.keyboard) navigator.keyboard.lock = async () => { throw new Error('Must not lock'); };
  });
  await page.goto('/'); await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click(); await expect(page.locator('#enter')).toBeHidden();
  await page.locator('#enter-limited').click(); await expect(page.locator('.pane-state')).toHaveText('LIVE');
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect(page.locator('#touch-keys [data-key=escape]')).toBeVisible();
  await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('mobile-input'); await page.locator('[data-key=enter]').click();
  await expect(page.locator('.xterm-screen')).toContainText('REPLY:mobile-input');
  const cancelled = await page.locator('.xterm-helper-textarea').evaluate(el => {
    const event = new KeyboardEvent('keydown', { key: 'w', metaKey: true, bubbles: true, cancelable: true }); el.dispatchEvent(event); return event.defaultPrevented;
  });
  expect(cancelled).toBe(false); await expect(page.locator('#close-terminal-dialog')).toBeHidden();
  await page.locator('#toggle-sidebar').click(); await expect(page.locator('.sidebar')).toBeVisible();
  await page.locator('#toggle-sidebar').click(); await page.locator('#open-files').click(); await expect(page.locator('#files-panel')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '../artifacts/herdr-web-mobile.png' });
});

test('immersive Cmd W opens terminal confirmation; cancel preserves the running agent', async ({ page }) => {
  await page.goto('/'); await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click(); await page.locator('#enter').click(); await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+w' : 'Control+w');
  await expect(page.locator('#close-terminal-dialog')).toBeVisible(); await expect(page.locator('#close-terminal-message')).toContainText('Agent');
  await page.locator('#cancel-terminal-close').click(); await expect(page.locator('.pane-state')).toHaveText('LIVE');
  await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('close-cancelled'); await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-screen')).toContainText('REPLY:close-cancelled');
});

test('file switching retains edits typed while a remote read is pending', async ({ page }) => {
  let delayed, serverRoute;
  await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
    const server = route.connectToServer(); serverRoute = route;
    server.onMessage(message => {
      if (typeof message === 'string') {
        const value = JSON.parse(message);
        if (value.type === 'feature' && value.value?.path?.endsWith('/new.txt')) { delayed = message; return; }
      }
      route.send(message);
    });
  });
  await page.goto('/'); await page.locator('#key').fill('test-only-key-012345678901234567890123456789');
  await page.getByRole('button', { name: '验证密钥' }).click(); await page.locator('#enter-limited').click();
  await expect(page.locator('.pane-state')).toHaveText('LIVE');
  const openSearch = async query => {
    await page.locator('#open-file-search').click();
    await page.getByRole('textbox', { name: '搜索关键词' }).fill(query);
    await page.getByRole('textbox', { name: '搜索关键词' }).press('Enter');
    await expect(page.locator('.search-result').first()).toContainText(query);
    await page.locator('.search-result').first().click();
  };
  await openSearch('example'); await expect(page.locator('.cm-content')).toBeVisible();
  await openSearch('new.txt'); await expect.poll(() => Boolean(delayed)).toBe(true);
  await page.locator('.cm-content').click(); await page.keyboard.type('keep-this-edit');
  serverRoute.send(delayed);
  await expect(page.locator('.file-alert')).toContainText('未保存修改');
  await expect(page.locator('.cm-content')).toContainText('keep-this-edit');
  await expect(page.locator('.file-path')).toContainText('example.js');
  await page.screenshot({ path: '../artifacts/herdr-web-pending-read.png' });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('keep-this-edit');
});
