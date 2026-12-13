import { expect, test } from '@playwright/test';
import { createRoomViaApi, openRoomFromCard, openRoomsPage, seedClient } from './helpers';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Los_Angeles' });

test('finds a chat day without loading the full transcript, previews a photo and replies', async ({ context, page, request }) => {
  const id = await seedClient(context);
  const room = await createRoomViaApi(request, id);
  const day = '2025-05-08';
  const calls: string[] = [];
  const shared = { roomId: room.id, clientId: id, timestamp: day + 'T12:00:00Z', username: 'Sam' };
  await page.route('**/api/rooms/' + room.id + '/message-calendar?*', route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('timeZone')).toBe('America/Los_Angeles');
    const date = query.get('date');
    calls.push(date ?? 'calendar');
    if (!date) return route.fulfill({ json: { dates: [day, '2025-05-12'] } });
    return route.fulfill({ json: {
      messages: [
        { ...shared, id: 'original', position: 0, messageType: 'text', content: 'A spring walk' },
        { ...shared, id: 'photo', position: 1, messageType: 'media', content: '',
          mediaAsset: { id: 'picture', kind: 'image', mimeType: 'image/png', byteSize: 128, width: 120, height: 90 } },
      ],
      next: null,
    } });
  });
  await page.route('**/api/media/picture/*', route => route.fulfill({
    json: { url: new URL('/test-picture', route.request().url()).href },
  }));
  await page.route('**/test-picture', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#345"/></svg>',
  }));
  await openRoomsPage(page);
  await openRoomFromCard(page, room);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Room Actions').tap();
  await page.getByText('Find by date', { exact: true }).tap();
  await expect(button('2025-05-09')).toBeDisabled();
  await button(day).tap();
  await expect(page.getByText('A spring walk')).toBeVisible();
  expect(calls).toEqual(['calendar', day]);
  await button('Open media viewer').tap();
  await expect(page.getByTestId('media-viewer-stage')).toBeVisible();
  await page.getByRole('dialog', { name: 'Images & videos' }).getByRole('button', { name: 'Close', exact: true }).tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Reply', exact: true }).first().tap();
  await expect(button('Cancel reply')).toBeVisible();
  await expect(page.getByText('A spring walk')).toBeVisible();
});
