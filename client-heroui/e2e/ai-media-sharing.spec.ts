import { expect, test } from '@playwright/test';
import {
  createRoomViaApi,
  editMessage,
  expectChatRoom,
  expectMessage,
  fakeAIResponseText,
  getClientRoomsViaApi,
  messageItem,
  openRoomFromCard,
  openRoomsPage,
  resetE2EData,
  seedClient,
  sendTextMessage,
  shortName,
  tinyPng,
  uniqueName,
} from './helpers';

const hasMediaStorageConfig = () =>
  Boolean(
    process.env.MEDIA_BUCKET_NAME ||
      process.env.S3_BUCKET ||
      process.env.AWS_BUCKET_NAME ||
      process.env.BUCKET_NAME ||
      ((process.env.NODE_ENV || 'development') !== 'production' && process.env.DISABLE_LOCAL_MEDIA_STORAGE !== 'true'),
  );

test.beforeEach(async ({ request }) => {
  await resetE2EData(request);
});

async function openOwnedRoom(page: Parameters<typeof openRoomsPage>[0], context: Parameters<typeof seedClient>[0], request: Parameters<typeof createRoomViaApi>[0]) {
  const clientId = await seedClient(context);
  const room = await createRoomViaApi(request, clientId, shortName('ai-room'));
  await openRoomsPage(page);
  await openRoomFromCard(page, room);
  return room;
}

async function askAI(page: Parameters<typeof openRoomsPage>[0], prompt: string) {
  const editor = page.getByTestId('message-editor');
  await editor.click();
  await page.keyboard.insertText(prompt);
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expectMessage(page, prompt).toBeVisible();
  await expectMessage(page, fakeAIResponseText(prompt)).toBeVisible();
}

test('requires both confirmations before switching to a premium model', async ({ page, context, request }) => {
  await openOwnedRoom(page, context, request);

  await page.getByRole('button', { name: 'AI Settings' }).click();
  const settingsDialog = page.getByRole('dialog', { name: 'AI Settings' });
  await settingsDialog.getByRole('button', { name: /Select AI Model/ }).click();
  await page.getByRole('option', { name: /Claude Opus 5\.6/ }).click();

  const pricingDialog = page.getByRole('dialog', { name: 'Confirm premium model pricing' });
  await expect(pricingDialog).toBeVisible();
  await expect(pricingDialog.getByText('$4/M in · $0.2/M cached · $20/M out', { exact: true })).toBeVisible();
  await pricingDialog.getByRole('button', { name: 'I understand' }).click();

  const switchDialog = page.getByRole('dialog', { name: 'Confirm model switch' });
  await expect(switchDialog).toBeVisible();
  await switchDialog.getByRole('button', { name: 'Switch model' }).click();

  await expect(settingsDialog.getByTestId('ai-model-select')).toContainText('Claude Opus 5.6');
  await settingsDialog.getByRole('button', { name: 'Apply' }).click();
});

test('streams a fake AI response and shows cost and cache metadata', async ({ page, context, request }) => {
  await openOwnedRoom(page, context, request);
  const prompt = uniqueName('ai-prompt');

  await askAI(page, prompt);

  const aiMessage = messageItem(page, fakeAIResponseText(prompt));
  await expect(aiMessage).toHaveAttribute('aria-busy', 'false');
  await aiMessage.locator('[data-message-body]').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('DeepSeek V4 Pro');
  await expect(menu).toContainText(/\$0\.000/);
  await expect(menu).toContainText('cache hit 25%');
});

test('retries a completed AI response without duplicating the old answer', async ({ page, context, request }) => {
  await openOwnedRoom(page, context, request);
  const prompt = uniqueName('retry-prompt');
  const responseText = fakeAIResponseText(prompt);

  await askAI(page, prompt);
  const aiMessage = messageItem(page, responseText);
  await expect(aiMessage).toHaveAttribute('aria-busy', 'false');
  const previousId = await aiMessage.getAttribute('data-message-id');
  expect(previousId).toBeTruthy();
  await aiMessage.locator('[data-message-body]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Retry' }).click();

  await expect(page.locator(`[data-message-id="${previousId}"]`)).toHaveCount(0);
  await expect(aiMessage).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByTestId('message-item').filter({ hasText: responseText })).toHaveCount(1);
});

test('edits a user message and asks AI against the updated text', async ({ page, context, request }) => {
  await openOwnedRoom(page, context, request);
  const originalText = uniqueName('edit-ai-original');
  const updatedText = uniqueName('edit-ai-updated');

  await sendTextMessage(page, originalText);
  await editMessage(page, originalText, updatedText, true);

  await expectMessage(page, originalText).toHaveCount(0);
  await expectMessage(page, fakeAIResponseText(updatedText)).toBeVisible();
  await expectMessage(page, fakeAIResponseText(updatedText)).toHaveAttribute('aria-busy', 'false');
});

test('keeps the photo and question while switching to a vision model', async ({ page, context, request }) => {
  await openOwnedRoom(page, context, request);
  const prompt = uniqueName('vision-draft');
  const editor = page.getByTestId('message-editor');
  await editor.click();
  await page.keyboard.insertText(prompt);
  await page.getByTestId('image-upload-input').setInputFiles(tinyPng);
  await expect(page.getByTestId('attachment-draft')).toHaveCount(1);
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.getByText(/Choose a model marked Vision/)).toBeVisible();
  await page.getByRole('button', { name: 'AI Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'AI Settings' });
  await dialog.getByRole('button', { name: /Select AI Model/ }).click();
  const flash = page.getByRole('option').filter({ hasText: 'DeepSeek V4.1 Flash' }).first();
  await expect(flash).toContainText('Vision');
  await flash.click();
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(editor).toContainText(prompt);
  await expect(page.getByTestId('attachment-draft')).toHaveCount(1);
  await expect(page.getByRole('img', { name: 'Shared image' })).toHaveCount(0);
});

test('uploads and sends an image message', async ({ page, context, request }) => {
  test.skip(!hasMediaStorageConfig(), 'Media object storage is not configured for the default E2E server.');
  await openOwnedRoom(page, context, request);

  await page.getByTestId('message-editor').click();
  await page.getByTestId('image-upload-input').setInputFiles(tinyPng);
  await expect(page.getByTestId('attachment-draft')).toHaveCount(1);
  const sendButton = page.getByRole('button', { name: 'Send' });
  await expect(sendButton).toBeEnabled();
  await sendButton.click();
  await expect(sendButton).not.toHaveAttribute('data-loading', 'true', { timeout: 20000 });
  await expect(page.getByTestId('attachment-draft')).toHaveCount(0, { timeout: 20000 });

  await expect(page.getByRole('img', { name: 'Shared image' }).first()).toBeVisible();
});

test('rejects SVG before upload while keeping the text draft intact', async ({ page, context, request }) => {
  test.skip(!hasMediaStorageConfig(), 'Media object storage is not configured for the default E2E server.');
  await openOwnedRoom(page, context, request);

  const draftText = uniqueName('svg-draft');
  const editor = page.getByTestId('message-editor');
  await editor.click();
  await page.keyboard.insertText(draftText);

  let mediaUploadRequests = 0;
  page.on('request', requestEvent => {
    if (requestEvent.method() === 'POST' && /\/api\/media\/uploads$/.test(new URL(requestEvent.url()).pathname)) {
      mediaUploadRequests += 1;
    }
  });

  await page.getByTestId('image-upload-input').setInputFiles({
    name: 'unsupported.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'),
  });

  await expect(page.getByRole('alert')).toContainText('Unsupported media file');
  await expect(page.getByTestId('attachment-draft')).toHaveCount(0);
  await expect(editor).toContainText(draftText);
  await expectMessage(page, draftText).toHaveCount(0);
  expect(mediaUploadRequests).toBe(0);

  await page.getByTestId('image-upload-input').setInputFiles(tinyPng);
  await expect(page.getByTestId('attachment-draft')).toHaveCount(1);
});

test('opens a shared room link and joins after confirmation', async ({ page, context, request }) => {
  await seedClient(context, uniqueName('share-joiner'));
  const room = await createRoomViaApi(request, uniqueName('share-owner'), shortName('shared'));

  await page.goto(`/?room=${room.id}`);
  await expect(page.getByText('Join Room?')).toBeVisible();
  await expect(page.getByRole('dialog').getByText(room.name, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Join' }).click();

  await expectChatRoom(page, room.name);
});

test('joins a newly protected room as its creator and lets a guest retry from a shared link', async ({ page, context, request, browser }) => {
  const owner = await seedClient(context);
  const name = shortName('locked');
  const password = 'guest-pass';
  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Create Room' }).click();
  const create = page.getByRole('dialog');
  await create.getByLabel('Room Name').fill(name);
  await create.locator('input[type=password]').fill(password);
  await create.getByRole('button', { name: 'Create Room' }).click();
  await expectChatRoom(page, name);

  const room = (await getClientRoomsViaApi(request, owner)).find(item => item.name === name);
  expect(room).toBeTruthy();
  const guest = await browser.newContext();
  try {
    await seedClient(guest);
    const joinPage = await guest.newPage();
    await joinPage.goto(`/?room=${room!.id}`);
    const dialog = joinPage.getByRole('dialog');
    await expect(dialog.getByText(name, { exact: true })).toBeVisible();
    const input = dialog.getByLabel('Password');
    await expect(dialog.getByRole('button', { name: 'Join' })).toBeDisabled();
    await input.fill('wrong');
    await input.press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText('Incorrect password. Try again.');
    await expect(input).toHaveValue('');
    await input.fill(password);
    await input.press('Enter');
    await expectChatRoom(joinPage, name);
  } finally {
    await guest.close();
  }
});
