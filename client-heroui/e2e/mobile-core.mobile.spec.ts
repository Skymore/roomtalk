import { expect, test } from '@playwright/test';
import {
  createRoomViaApi,
  expectChatRoom,
  expectMessage,
  holdMessage,
  openRoomFromCard,
  openRoomsPage,
  postMessageViaApi,
  resetE2EData,
  seedClient,
  sendTextMessage,
  shortName,
} from './helpers';

test.beforeEach(async ({ request }) => {
  await resetE2EData(request);
});

test('discards a username draft on navigation and keeps the editor closed after Enter', async ({ page, context }) => {
  await seedClient(context, 'River');
  await openRoomsPage(page);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const edit = page.getByRole('button', { name: 'Edit Username' });
  const input = page.getByRole('textbox', { name: 'Username', exact: true });
  await settings.click();
  await edit.click();
  await input.fill('Platform');
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await settings.click();
  await edit.click();
  await expect(input).toHaveValue('River');
  await input.fill('  North  ');
  await input.press('Enter');
  await expect(edit).toBeFocused();
  await expect(page.getByRole('main', { name: 'Settings' }).getByText('North', { exact: true })).toBeVisible();
  await expect(input).toHaveCount(0);
});

test('creates a room and sends a message on mobile', async ({ page, context }) => {
  await seedClient(context);
  const roomName = shortName('mobile');
  const message = shortName('msg');

  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Create Room' }).click();
  await page.getByLabel('Room Name').fill(roomName);
  await page.locator('[role="dialog"]').getByRole('button', { name: 'Create Room' }).click();

  await expectChatRoom(page, roomName);
  await sendTextMessage(page, message);
});

test('groups consecutive messages and jumps back to a manually quoted message on mobile', async ({ page, context, request }) => {
  const clientId = await seedClient(context);
  const room = await createRoomViaApi(request, clientId, shortName('mobile-reply'));
  await openRoomsPage(page);
  await openRoomFromCard(page, room);
  await sendTextMessage(page, 'Can we meet at seven?');
  await sendTextMessage(page, 'I can book the room.');
  const rows = page.getByTestId('message-item');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toHaveAttribute('data-continuation', 'true');
  await expect(rows.last()).toHaveAttribute('aria-busy', 'false');
  const spacing = await rows.evaluateAll(([first, second]) => {
    const a = first.getBoundingClientRect();
    const b = second.getBoundingClientRect();
    return { gap: b.top - a.bottom, height: b.height };
  });
  expect(spacing.gap).toBeCloseTo(4);
  expect(spacing.height).toBeLessThanOrEqual(48);
  await expect(page.getByTestId('message-list-scroll').locator('time')).toHaveCount(1);
  for (const action of ['Copy', 'Reply', 'More']) {
    await expect(rows.getByRole('button', { name: action, exact: true })).toHaveCount(0);
  }
  await holdMessage(rows.first());
  await expect(page.getByRole('menuitem', { name: 'Copy', exact: true })).toBeInViewport();
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeInViewport();
  await page.getByRole('menuitem', { name: 'Reply', exact: true }).tap();
  await expect(page.getByLabel('Cancel reply')).toBeVisible();
  await expect(page.getByRole('menu', { includeHidden: true })).toHaveCount(0);
  await sendTextMessage(page, 'Make that seven thirty.');
  await expect(rows).toHaveCount(3);
  await expect(rows.last().getByTitle('Show original message')).toContainText('Can we meet at seven?');
  await rows.last().getByTitle('Show original message').click();
  await expect(rows.first()).toBeFocused();
  await expect(rows.first()).toBeInViewport();

  const header = page.locator('header').filter({ has: page.getByTestId('chat-room-title') });
  await expect(header.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0);
  await header.getByRole('button', { name: 'Room Actions' }).click();
  await page.getByText('Export', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Export HTML' })).toBeVisible();
  await expect(page.getByText(/Cost:/).filter({ visible: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'AI Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'AI Settings' }).getByText(/Cost:/)).toBeVisible();
});

test('long press opens the menu and dragging the same touch selects only that text', async ({ page, context, request }) => {
  const clientId = await seedClient(context);
  const room = await createRoomViaApi(request, clientId, shortName('mobile-select'));
  await postMessageViaApi(request, room.id, clientId, '今天一起去打球怎么样。');
  await openRoomsPage(page);
  await openRoomFromCard(page, room);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
  }));
  await page.evaluate(() => {
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true, value: class { constructor(public text: string) {} },
    });
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => [],
        speak: ({ text }: { text: string }) => { document.body.dataset.spoken = text; },
        cancel: () => {},
      },
    });
  });
  const text = page.locator('[data-message-text]');
  const menu = page.getByRole('menu');
  const items = menu.getByRole('menuitem');
  const touch = (type: string, offset: number) => text.evaluate((root, { type, offset }) => {
    const node = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    const rect = range.getBoundingClientRect();
    const point = { clientX: rect.left + 1, clientY: rect.top + rect.height / 2 };
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      touches: type === 'touchend' ? [] : [point], changedTouches: [point],
    });
    root.dispatchEvent(event);
    return event.defaultPrevented;
  }, { type, offset });
  // A touch interrupted outside the original bubble must leave a tappable menu.
  await touch('touchstart', 2);
  await expect(menu).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('touchcancel', { bubbles: true })));
  await menu.getByRole('menuitem', { name: 'Read aloud' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-spoken', '今天一起去打球怎么样。');
  await page.getByRole('button', { name: 'Stop reading' }).tap();

  for (const [from, to] of [[2, 7], [7, 2]]) {
    await touch('touchstart', from);
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Reply' })).toBeVisible();
    await expect(page.locator('[data-selection-mark]')).toHaveCount(0);
    expect(await touch('touchmove', to)).toBe(true);
    await expect(menu).toBeHidden();
    await expect(page.locator('[data-selection-mark]').first()).toBeVisible();
    await touch('touchend', to);
    await expect(menu).toBeVisible();
    await expect(items).toHaveText(['Copy', 'Select all', 'Read aloud']);
    await expect(menu.locator('svg')).toHaveCount(0);
    await expect(page.locator('[data-selection-handle]')).toHaveCount(2);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
    await page.getByRole('menuitem', { name: 'Copy', exact: true }).tap();
    await expect(page.locator('body')).toHaveAttribute('data-copied', '一起去打球');
    await expect(page.locator('[data-selection-mark]')).toHaveCount(0);
    await page.evaluate(() => { delete document.body.dataset.copied; });
  }
  await touch('touchstart', 2);
  await expect(menu).toBeVisible();
  await touch('touchmove', 7);
  await touch('touchend', 7);
  await menu.getByRole('menuitem', { name: 'Read aloud' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-spoken', '一起去打球');

  await holdMessage(page.getByTestId('message-item'));
  await menu.getByRole('menuitem', { name: 'Select text' }).tap();
  await menu.getByRole('menuitem', { name: 'Select all' }).tap();
  await expect(items).toHaveText(['Copy', 'Read aloud']);
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-copied', '今天一起去打球怎么样。');

  await touch('touchstart', 10);
  await expect(menu).toBeVisible();
  await touch('touchend', 10);
  await menu.getByRole('menuitem', { name: 'Select text' }).tap();
  await menu.getByRole('menuitem', { name: 'Read aloud' }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-spoken', /样$/);
});

test('keeps room notification preferences across a mobile reload', async ({ page, context, request }) => {
  const clientId = await seedClient(context);
  const room = await createRoomViaApi(request, clientId, shortName('mobile-mute'));
  await openRoomsPage(page);
  await openRoomFromCard(page, room);

  const muted = page.getByTestId('room-notifications-muted-icon');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const changePreference = async (action: string, expected: string) => {
    await page.getByLabel('Room Actions').click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await settings.getByRole('tab', { name: 'My settings' }).click();
    await settings.getByRole('button', { name: action, exact: true }).click();
    await expect(settings.getByRole('button', { name: expected, exact: true })).toBeEnabled();
    await settings.getByRole('button', { name: 'Close' }).click();
    await expect(settings).toBeHidden();
  };

  await changePreference('Mute notifications', 'Unmute notifications');
  await expect(muted).toBeVisible();
  await page.reload();
  await expectChatRoom(page, room.name);
  await expect(muted).toBeVisible();
  await changePreference('Unmute notifications', 'Mute notifications');
  await expect(muted).toHaveCount(0);
});

test('keeps the chat scroller expanded behind the mobile input overlay', async ({ page, context, request }) => {
  const clientId = await seedClient(context);
  const room = await createRoomViaApi(request, clientId, shortName('mobile-layout'));

  await openRoomsPage(page);
  await openRoomFromCard(page, room);

  const messageList = page.getByTestId('message-list-scroll');
  const inputPanel = page.getByTestId('message-input-panel');
  const bottomNav = page.getByTestId('bottom-nav');

  await expect(messageList).toBeVisible();
  await expect(inputPanel).toBeVisible();
  await expect(bottomNav).toBeVisible();

  const layout = await page.evaluate(() => {
    const rectFor = (testId: string) => {
      const element = document.querySelector(`[data-testid="${testId}"]`);
      if (!element) throw new Error(`Missing ${testId}`);
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
      };
    };

    return {
      viewportHeight: window.innerHeight,
      messageList: rectFor('message-list-scroll'),
      inputPanel: rectFor('message-input-panel'),
      bottomNav: rectFor('bottom-nav'),
    };
  });

  expect(layout.messageList.height).toBeGreaterThan(layout.viewportHeight * 0.2);
  expect(layout.inputPanel.top).toBeCloseTo(layout.messageList.bottom, 1);
  expect(layout.bottomNav.top - layout.inputPanel.bottom).toBeLessThanOrEqual(4);
});

test('keeps all composer actions on one row with a single attachment picker', async ({ page, context, request }) => {
  await context.route(/https?:\/\/(api\.iconify\.design|api\.simplesvg\.com|api\.unisvg\.com)\//, route => route.abort());
  const clientId = await seedClient(context);
  const room = await createRoomViaApi(request, clientId, shortName('one-row'));
  await openRoomsPage(page);
  await openRoomFromCard(page, room);

  await expect(page.getByTestId('bottom-nav').locator('button svg')).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Room Actions', exact: true }).locator('svg')).toBeVisible();
  const panel = page.getByTestId('message-input-panel');
  const attach = panel.getByRole('button', { name: 'Attachment', exact: true });
  await expect(attach).toBeEnabled();
  await expect(page.getByTestId('message-editor')).not.toHaveAttribute('data-placeholder', /.+/);
  await expect(panel.getByText('Room only', { exact: true })).toHaveClass(/sr-only/);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 760 });
    const controls = panel.getByRole('button');
    await expect(controls).toHaveCount(6);
    const bounds = await controls.evaluateAll(buttons => buttons.map(button => {
      const { left, right, top, height } = button.getBoundingClientRect();
      return { left, right, center: top + height / 2 };
    }).sort((a, b) => a.left - b.left));
    for (const [index, button] of bounds.entries()) {
      expect(Math.abs(button.center - bounds[0].center)).toBeLessThan(1);
      expect(button.right - button.left).toBeGreaterThanOrEqual(40);
      expect(button.left).toBeGreaterThanOrEqual(bounds[index - 1]?.right ?? 0);
      expect(button.right).toBeLessThanOrEqual(width);
    }
  }

  for (const [label, input] of [['Photos & videos', 'image-upload-input'], ['Files', 'file-upload-input']]) {
    await attach.click();
    const choice = page.getByRole('button', { name: label, exact: true });
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), choice.click()]);
    expect(await picker.element().getAttribute('data-testid')).toBe(input);
    await picker.setFiles([]);
    await expect(choice).not.toBeVisible();
  }
});

test('keeps a multiline editor usable at 320px without squeezing it beside the toolbar', async ({ page, context, request }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const clientId = await seedClient(context);
  const room = await createRoomViaApi(request, clientId, shortName('mobile-composer'));

  await openRoomsPage(page);
  await openRoomFromCard(page, room);

  const editor = page.getByTestId('message-editor');
  await editor.fill('mobile multiline draft\nwith a second line');

  const layout = await page.evaluate(() => {
    const rect = (testId: string) => {
      const element = document.querySelector(`[data-testid="${testId}"]`);
      if (!element) throw new Error(`Missing ${testId}`);
      const bounds = element.getBoundingClientRect();
      return {
        top: bounds.top,
        bottom: bounds.bottom,
        width: bounds.width,
      };
    };

    return {
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      editor: rect('message-editor'),
      toolbar: rect('message-input-toolbar'),
      panel: rect('message-input-panel'),
    };
  });

  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.editor.width).toBeGreaterThan(layout.panel.width * 0.8);
  expect(layout.toolbar.top).toBeGreaterThanOrEqual(layout.editor.bottom - 1);
});

test('restores the active room and text draft after a mobile browser reload', async ({ page, context, request }) => {
  const clientId = await seedClient(context, shortName('mobile-restore-client'));
  const room = await createRoomViaApi(request, clientId, shortName('mobile-restore'));
  const message = shortName('mobile-restore-msg');

  await postMessageViaApi(request, room.id, clientId, message);
  await openRoomsPage(page);
  await openRoomFromCard(page, room);
  await expectMessage(page, message).toBeVisible();

  const editor = page.getByTestId('message-editor');
  await editor.fill('Unsent mobile draft\nSecond line');
  await page.reload();

  await expectChatRoom(page, room.name);
  await expectMessage(page, message).toBeVisible();
  await expect(editor).toHaveText('Unsent mobile draft\nSecond line');
});
