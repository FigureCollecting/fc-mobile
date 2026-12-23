// Sign Out in the built app when the device does not let it: another window holds the local store, or the disk is full.
// It never hangs and never fails in silence: either the tokens are gone, or Profile says the person is still signed in.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { E2E_SUB, seedSignedIn, stubOffMachine } from './signedIn';

test.use({ serviceWorkers: 'block', viewport: { width: 412, height: 915 } });
test.setTimeout(60_000);

const ACCOUNT = `Account ${E2E_SUB.slice(0, 8)}`;
const LEFT = /\/flows\/-\/cancel\/|\/end-session\//;
const PICTURES = 'fc-owned-media-v1';
/** A page of this origin with no app in it. */
const AWAY = '/api/__sign-out-limits-away';

async function openProfile(page: Page, context: BrowserContext): Promise<string[]> {
  const answered = await stubOffMachine(context);
  await seedSignedIn(page);
  await page.goto('/profile');
  await expect(page.getByText(ACCOUNT)).toBeVisible({ timeout: 15_000 });
  answered.length = 0;
  return answered;
}

async function signOut(page: Page): Promise<void> {
  await page.locator('.profile__item--danger').click();
  await page.locator('.sign-out-confirm__btn--danger').click();
}

async function expectStillSignedIn(page: Page, answered: string[]): Promise<void> {
  const notice = page.getByRole('alert').filter({ hasText: 'You are still signed in.' });
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await expect(notice).toBeInViewport();
  await expect(page.getByText(ACCOUNT)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/profile');
  expect(answered.filter((url) => LEFT.test(url))).toEqual([]);
}

async function expectSignedOut(page: Page, answered: string[]): Promise<void> {
  // settled on the server's own page: a load of the app before that would cut into the sign-out
  await page.waitForURL(/\/end-session\//, { timeout: 20_000 });
  expect(answered.filter((url) => LEFT.test(url)).length).toBeGreaterThan(0);
  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
}

/** From here on a delete of a token row fails as on a full disk: for good, or while the kept pictures take the room. */
async function fillDisk(page: Page, roomInPictures: boolean): Promise<void> {
  await page.evaluate(
    async ({ roomInPictures, name }) => {
      if (roomInPictures) await (await caches.open(name)).put('/d/a-picture', new Response('x'));
      let full = true;
      const dropped = CacheStorage.prototype.delete;
      CacheStorage.prototype.delete = async function (this: CacheStorage, cache: string) {
        const done = await dropped.call(this, cache);
        if (roomInPictures && cache === name) full = false;
        return done;
      };
      const del = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
        if (full && String(key).startsWith('tokens:')) throw new DOMException('no space', 'QuotaExceededError');
        return del.call(this, key);
      };
    },
    { roomInPictures, name: PICTURES },
  );
}

test('another window holds the store: Profile says so, and Sign Out works once that window lets go', async ({ page, context }) => {
  const answered = await openProfile(page, context);
  await context.route(`**${AWAY}`, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>away</title><p>away' }));
  const other = await context.newPage();
  await other.goto(AWAY);
  await other.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('fc-mobile');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const store = db.transaction('auth', 'readwrite').objectStore('auth');
    const again = (): void => void (store.get('current').onsuccess = again);
    again();
  });
  await page.bringToFront();
  await signOut(page);
  await expectStillSignedIn(page, answered);
  await other.close();
  await signOut(page);
  await expectSignedOut(page, answered);
});

test('the disk is full of pictures: they make room, and Sign Out goes through', async ({ page, context }) => {
  const answered = await openProfile(page, context);
  await fillDisk(page, true);
  await signOut(page);
  await expectSignedOut(page, answered);
});

test('the disk is full and nothing can make room: Profile says so', async ({ page, context }) => {
  const answered = await openProfile(page, context);
  await fillDisk(page, false);
  await signOut(page);
  await expectStillSignedIn(page, answered);
});
