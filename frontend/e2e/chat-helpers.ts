import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  expect,
  type Page,
} from '@playwright/test';
import { SLOW, signIn, signUpByApi } from './helpers';

export interface Person {
  context: BrowserContext;
  page: Page;
  name: string;
  username: string;
  email: string;
}

/** A new account in its own browser context: its own cookies and its own IndexedDB. */
/**
 * A browser for one person, as a returning user: the chat list's promo bar ("Get notified" /
 * "Install the app") stays away, so it never covers a row under a click. The bar has its own
 * component tests, and push.spec.ts covers pushes.
 */
async function newContext(
  browser: Browser,
  options: BrowserContextOptions = {},
): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  await context.addInitScript(() => {
    try {
      localStorage.setItem('zuvo.push.card-dismissed', '1');
      localStorage.setItem('zuvo.push.nudge-off', '1');
      localStorage.setItem(
        'zuvo-install',
        JSON.stringify({ state: { bannerDismissed: true }, version: 0 }),
      );
    } catch {
      // No storage: the card may show, nothing more.
    }
  });
  return context;
}

export async function newPerson(
  browser: Browser,
  name: string,
  options: BrowserContextOptions = {},
): Promise<Person> {
  const context = await newContext(browser, options);
  const page = await context.newPage();
  // Random: tests in parallel workers start within the same millisecond.
  const username = `${name.toLowerCase()}${Math.random().toString(36).slice(2, 12)}`;
  const email = await signUpByApi(page, name, username);
  return { context, page, name, username, email };
}

/** The same account on another device. */
export async function secondDevice(browser: Browser, person: Person): Promise<Page> {
  const context = await newContext(browser);
  const page = await context.newPage();
  await signIn(page, person.email);
  return page;
}

/** New chat → find the person → Enter. The chat opens at once. */
export async function openChatWith(page: Page, person: Person): Promise<void> {
  await page.getByRole('button', { name: 'New chat' }).click();
  const picker = page.getByRole('dialog', { name: 'New chat' });
  await picker.getByRole('combobox').fill(person.username);
  // Until the search answers, the list shows recent people and suggestions (people from other
  // tests too), and may hold a single other person for a moment: wait for exactly this one.
  const options = picker.getByRole('option');
  await expect
    .poll(async () => {
      const texts = await options.allTextContents();
      return texts.length === 1 && texts[0]?.includes(`@${person.username}`);
    }, SLOW)
    .toBe(true);
  await picker.getByRole('combobox').press('Enter');
  await expect(thread(page, person.name)).toBeAttached(SLOW);
}

export const thread = (page: Page, chatName: string) =>
  page.getByRole('list', { name: chatName, exact: true }).or(page.getByText(/^No messages yet\./));

/** Opens a chat from the list, on phones and on desktop alike. */
export async function openFromList(page: Page, chatName: string): Promise<void> {
  await page.getByRole('link', { name: new RegExp(chatName) }).click();
  await expect(page).toHaveURL(/\/chats\/[0-9a-f]{24}$/, SLOW);
}

/** Types and clicks Send: Enter only sends on desktop, the button works everywhere. */
export async function send(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Write a message' }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

/**
 * A message the server has accepted: its row has a sequence number (`data-seq`). Until then the
 * bubble is only on this device: no reply, and its menu has only Retry and Delete (see canAct and
 * isUnsent). Waiting for this before acting on it, or before leaving the page, keeps tests off
 * that race.
 */
export const sentRow = (page: Page, chatName: string, text: string) =>
  page
    .getByRole('list', { name: chatName, exact: true })
    .locator('[data-seq]')
    .filter({ has: page.getByText(text, { exact: true }) });

export async function expectSent(page: Page, chatName: string, text: string): Promise<void> {
  await expect(sentRow(page, chatName, text)).toBeVisible(SLOW);
}

/** Right click on a sent message: its menu. */
export async function messageMenu(page: Page, chatName: string, text: string) {
  await expectSent(page, chatName, text);
  await sentRow(page, chatName, text).getByText(text, { exact: true }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Message actions' });
  await expect(menu).toBeVisible();
  return menu;
}

/** Message texts in the order shown. */
export const bubbles = (page: Page, chatName: string) =>
  page
    .getByRole('list', { name: chatName, exact: true })
    .locator('[data-formatted]')
    .allTextContents();

export async function expectBubbles(page: Page, chatName: string, texts: string[]): Promise<void> {
  await expect.poll(() => bubbles(page, chatName), SLOW).toEqual(texts);
}

/** Names of this page's Zuvo databases. */
export const localDatabases = (page: Page) =>
  page.evaluate(async () =>
    (await indexedDB.databases()).flatMap(({ name }) => (name?.startsWith('zuvo-') ? [name] : [])),
  );

/** Names of the Web Locks held in this browser context. */
export const heldLocks = (page: Page) =>
  page.evaluate(async () =>
    ((await navigator.locks.query()).held ?? []).flatMap(({ name }) => (name ? [name] : [])),
  );

/** New chat → New group → pick people → name it. The group opens. */
export async function createGroup(page: Page, name: string, members: Person[]) {
  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'New group' }).click();
  const dialog = page.getByRole('dialog', { name: 'New group' });
  const results = dialog.getByRole('list', { name: 'People', exact: true });
  for (const member of members) {
    await dialog.getByRole('searchbox').fill(member.username);
    // The search is debounced: until it answers, the list still shows recent people. Wait for the
    // answer (only this person), so the tap lands on a list that no longer changes under it.
    await expect
      .poll(async () => {
        const texts = await results.getByRole('button').allTextContents();
        return texts.length === 1 && texts[0]?.includes(`@${member.username}`);
      }, SLOW)
      .toBe(true);
    await results.getByRole('button', { name: new RegExp(`@${member.username}`) }).click();
    await expect(dialog.getByRole('list', { name: 'Selected people' })).toContainText(
      member.name,
      SLOW,
    );
  }
  await dialog.getByRole('button', { name: 'Next' }).click();
  const details = page.getByRole('dialog', { name: 'Name your group' });
  await details.getByRole('textbox', { name: 'Group name' }).fill(name);
  await details.getByRole('button', { name: 'Create group' }).click();
  await expect(page.getByRole('heading', { name })).toBeAttached(SLOW);
}
