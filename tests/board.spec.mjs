// Copyright (c) 2026 Aaron Kreis (https://aaron.de). Licensed under the MIT License, see LICENSE.
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BOARD_URL = pathToFileURL(resolve(root, 'board.html')).href;
const UNIT_URL = pathToFileURL(resolve(root, 'tests', 'unit.html')).href;
const KEY = 'personal-kanban-board.v1';

function boardState(tasks, extra = {}) {
  return {
    version: 5,
    revision: 0,
    language: 'de',
    activeProjectId: 'general',
    projects: [{
      id: 'general',
      title: 'General',
      columns: [
        { id: 'backlog', title: 'Backlog', color: '#d95d45', done: false },
        { id: 'done', title: 'Done', color: '#34835b', done: true }
      ],
      tasks
    }],
    ...extra
  };
}

const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), KEY);

async function openBoard(page, data) {
  await page.goto(BOARD_URL);
  await page.evaluate((key) => { localStorage.clear(); }, KEY);
  if (data !== undefined) {
    await page.evaluate(([key, value]) => localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)), [KEY, data]);
  }
  await page.reload();
}

async function openSettings(page) {
  await page.click('#open-settings');
  await expect(page.locator('#settings-dialog')).toHaveJSProperty('open', true);
}

// Confirms the board's own question window and returns its text.
async function confirmQuestion(page, answer = true) {
  const dialog = page.locator('#confirm-dialog');
  await expect(dialog).toHaveJSProperty('open', true);
  const message = await page.locator('#confirm-message').textContent();
  await page.click(answer ? '#confirm-ok' : '#confirm-cancel');
  await expect(dialog).toHaveJSProperty('open', false);
  return message;
}

async function createStory(page, title) {
  await page.click('#create-story');
  await page.fill('#story-title', title);
  await page.click('#story-form button[type=submit]');
}

test.beforeEach(async ({ page }) => {
  // Records every violation of the Content Security Policy and every script error.
  await page.addInitScript(() => {
    window.__problems = [];
    document.addEventListener('securitypolicyviolation', (event) => window.__problems.push(`CSP ${event.violatedDirective} ${event.blockedURI}`));
    window.addEventListener('error', (event) => window.__problems.push(`Fehler ${event.message}`));
  });
  page.on('dialog', (dialog) => dialog.accept());
});

test.afterEach(async ({ page }) => {
  const problems = await page.evaluate(() => window.__problems || []).catch(() => []);
  expect(problems).toEqual([]);
});

test('Neues Board startet auf Englisch', async ({ page }) => {
  await openBoard(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#create-story')).toHaveText('+ New entry');
  await expect(page.locator('#open-settings')).toHaveText('Settings');
  // The first start never shows an empty board: the project General exists with its columns.
  await expect(page.locator('.project-tab')).toHaveText('General (0)');
  await expect(page.locator('.board-empty')).toHaveCount(0);
  await expect(page.locator('.column')).not.toHaveCount(0);
  await expect(page.locator('.empty-state').first()).toHaveText('No entries in this column.');
  await expect(page.locator('.filter-status')).toHaveText('No entries yet');
  await createStory(page, 'Erster');
  await expect(page.locator('.filter-status')).toHaveText('1 of 1 entry shown');
  // Entries are called entries; "Story" only appears as the name of a type.
  expect(await page.locator('body').innerText()).not.toMatch(/stories|new story|edit story/i);
  await page.click('#create-story');
  await expect(page.locator('#story-description')).toHaveAttribute('data-placeholder', 'Enter a description');
});

test('Sprache wird in den Einstellungen umgestellt und gilt für alle Tabs', async ({ page, context }) => {
  await openBoard(page);
  const second = await context.newPage();
  await second.goto(BOARD_URL);
  await openSettings(page);
  await expect(page.locator('[data-language=en]')).toHaveAttribute('aria-pressed', 'true');
  await page.click('[data-language=de]');
  await expect(page.locator('#settings-dialog-title')).toHaveText('Einstellungen');
  await expect(page.locator('[data-language=de]')).toHaveAttribute('aria-pressed', 'true');
  await page.click('#close-settings');
  await expect(page.locator('#create-story')).toHaveText('+ Neuer Eintrag');
  await expect(second.locator('#create-story')).toHaveText('+ Neuer Eintrag');
  await page.reload();
  await expect(page.locator('#create-story')).toHaveText('+ Neuer Eintrag');
  await page.click('#create-story');
  await expect(page.locator('#story-description')).toHaveAttribute('data-placeholder', 'Beschreibung eingeben');
});

test('Modultests im Browser bestehen', async ({ page }) => {
  await page.goto(UNIT_URL);
  const result = await page.waitForFunction(() => window.unitTestResult).then((handle) => handle.jsonValue());
  const failures = await page.locator('li.failed').allTextContents();
  expect(failures).toEqual([]);
  expect(result.failed).toBe(0);
  // The attack samples contain style attributes. The Content Security Policy
  // blocks and reports them while they are parsed, before the sanitizer removes
  // them. These reports are expected; all other problems still count.
  await page.evaluate(() => { window.__problems = window.__problems.filter((problem) => !problem.startsWith('CSP style-src')); });
});

test('Schadcode in Beschreibungen wird nicht ausgeführt', async ({ page }) => {
  const attacks = [
    '<img src=x onerror="window.__xss=1">',
    '<svg><style><img src=x onerror="window.__xss=2"></style></svg>',
    '<math><mtext><table><mglyph><style><img src=x onerror="window.__xss=3">',
    '<noscript><p title="</noscript><img src=x onerror=window.__xss=4>">',
    '<a href="javascript:window.__xss=5">x</a><b onclick="window.__xss=6">b</b>',
    '<details open ontoggle="window.__xss=7">d</details>'
  ];
  await openBoard(page, boardState(attacks.map((description, index) => ({ id: `t${index}`, title: `T${index}`, description, columnId: 'backlog' }))));
  for (let index = 0; index < attacks.length; index += 1) {
    await page.click(`[data-action=edit-task][data-id=t${index}]`);
    await page.click('#cancel-story');
  }
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  const attributes = await page.$$eval('.ticket-description *', (elements) => elements
    .filter((element) => [...element.attributes].some((attribute) => !(element.tagName === 'FONT' && attribute.name === 'color')))
    .map((element) => element.outerHTML));
  expect(attributes).toEqual([]);
});

test('Ein fehlerhafter Eintrag löscht nicht mehr das ganze Board', async ({ page }) => {
  await openBoard(page, boardState([
    { id: 'a', title: 'Wichtig', description: '', columnId: 'backlog' },
    { id: 'b', title: 'Defekt', description: '', columnId: 'gibtsnicht' }
  ]));
  await expect(page.locator('.ticket')).toHaveCount(2);
  await expect(page.locator('.notice-warning')).toContainText('Ein Eintrag wurde korrigiert');
  await openSettings(page);
  await page.click('[data-language=en]');
  expect((await stored(page)).projects[0].tasks.map((task) => task.title)).toEqual(['Wichtig', 'Defekt']);
  expect(await page.evaluate((key) => localStorage.getItem(`${key}.backup`), KEY)).toContain('gibtsnicht');
});

test('Unlesbare Daten werden gesichert und lassen sich herunterladen', async ({ page }) => {
  await openBoard(page, '{kaputt');
  await expect(page.locator('.notice')).toContainText('could not be read');
  const downloadPromise = page.waitForEvent('download');
  await page.click('.notice-action');
  const download = await downloadPromise;
  expect(await readFile(await download.path(), 'utf8')).toBe('{kaputt');
  await createStory(page, 'Neu');
  expect(await page.evaluate((key) => localStorage.getItem(`${key}.backup`), KEY)).toBe('{kaputt');
});

test('Zwei offene Tabs überschreiben sich nicht mehr', async ({ page, context }) => {
  await openBoard(page);
  const second = await context.newPage();
  await second.goto(BOARD_URL);
  await createStory(page, 'Aus Tab A');
  await expect(second.locator('.ticket h3')).toHaveText(['Aus Tab A']);
  await expect(second.locator('.notice')).toContainText('changed in another tab');
  await createStory(second, 'Aus Tab B');
  await expect(page.locator('.ticket h3')).toHaveText(['Aus Tab A', 'Aus Tab B']);
  await page.reload();
  await expect(page.locator('.ticket h3')).toHaveText(['Aus Tab A', 'Aus Tab B']);
});

test('Projektwechsel in einem Tab verstellt den anderen Tab nicht', async ({ page, context }) => {
  await openBoard(page);
  const second = await context.newPage();
  await second.goto(BOARD_URL);
  await page.click('#create-project');
  await page.fill('#project-title', 'Website');
  await page.click('#project-form button[type=submit]');
  await expect(second.locator('.project-tab')).toHaveCount(2);
  await expect(second.locator('.project-tab[aria-selected=true]')).toContainText('General');
});

test('Gleichzeitige Änderung ohne Benachrichtigung wird als Konflikt erkannt', async ({ page }) => {
  await openBoard(page, boardState([]));
  // Ändert den Speicher, ohne dass dieser Tab davon erfährt.
  await page.evaluate((key) => {
    const data = JSON.parse(localStorage.getItem(key));
    data.revision = 1;
    data.projects[0].tasks.push({ id: 'x', title: 'Extern', description: '', priority: 'normal', columnId: 'backlog' });
    localStorage.setItem(key, JSON.stringify(data));
  }, KEY);
  await createStory(page, 'Lokal');
  await expect(page.locator('#story-error')).toContainText('in einem anderen Tab geändert');
  await expect(page.locator('#story-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('.ticket h3')).toHaveText(['Extern']);
  await page.click('#story-form button[type=submit]');
  await expect(page.locator('#story-dialog')).toHaveJSProperty('open', false);
  expect((await stored(page)).projects[0].tasks.map((task) => task.title)).toEqual(['Extern', 'Lokal']);
});

test('Speicherfehler wird gemeldet und erzeugt keine doppelten Einträge', async ({ page }) => {
  await openBoard(page, boardState([]));
  await page.evaluate(() => {
    window.__setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new DOMException('voll', 'QuotaExceededError'); };
  });
  await createStory(page, 'Q');
  await expect(page.locator('#story-error')).toContainText('Speichern fehlgeschlagen');
  await expect(page.locator('.ticket')).toHaveCount(0);
  await page.evaluate(() => { Storage.prototype.setItem = window.__setItem; });
  await page.click('#story-form button[type=submit]');
  await expect(page.locator('.ticket h3')).toHaveText(['Q']);
  expect((await stored(page)).projects[0].tasks).toHaveLength(1);
});

test('Board bleibt ohne Browserspeicher bedienbar', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('gesperrt', 'SecurityError'); } });
  });
  await page.goto(BOARD_URL);
  await expect(page.locator('.notice-error')).toContainText('Browser storage is not available');
  await openSettings(page);
  await page.click('[data-language=de]');
  await page.click('#close-settings');
  await expect(page.locator('#create-story')).toHaveText('+ Neuer Eintrag');
  await createStory(page, 'X');
  await expect(page.locator('#story-error')).toContainText('Speichern fehlgeschlagen');
});

test('Spalte umbenennen behält Farbe, Erledigt-Markierung steuert die Zählung', async ({ page }) => {
  await openBoard(page, boardState([
    { id: 'a', title: 'Offen', description: '', columnId: 'backlog' },
    { id: 'b', title: 'Fertig', description: '', columnId: 'done' }
  ]));
  await expect(page.locator('.project-tab')).toHaveText('Allgemein (1)');
  await page.click('[data-action=edit-column][data-id=done]');
  await expect(page.locator('#column-color')).toHaveValue('#34835b');
  await expect(page.locator('#column-done')).toBeChecked();
  await page.fill('#column-title', 'Erledigt');
  await page.click('#column-form button[type=submit]');
  expect((await stored(page)).projects[0].columns[1]).toEqual({ id: 'done', title: 'Erledigt', color: '#34835b', done: true });
  await page.click('[data-action=edit-column][data-id=done]');
  await page.uncheck('#column-done');
  await page.click('#column-form button[type=submit]');
  await expect(page.locator('.project-tab')).toHaveText('Allgemein (2)');
});

test('Neue Spalte bekommt die nächste Farbe aus der Palette', async ({ page }) => {
  await openBoard(page, boardState([]));
  await page.click('#create-column');
  await expect(page.locator('#column-color')).toHaveValue('#c58b12');
  // The done checkbox only appears when editing an existing column.
  await expect(page.locator('#column-done')).toBeHidden();
  await page.fill('#column-title', 'Review');
  await page.click('#column-form button[type=submit]');
  expect((await stored(page)).projects[0].columns.at(-1).done).toBe(false);
  await page.click('[data-action=edit-column][data-id=done]');
  await expect(page.locator('#column-done')).toBeVisible();
});

test('Ungültige Priorität wird als Normal angezeigt', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'P', description: '', columnId: 'backlog', priority: 'constructor' }]));
  await expect(page.locator('.priority-badge')).toHaveText('Normal');
});

test('Zu lange Beschreibung wird abgelehnt statt abgeschnitten', async ({ page }) => {
  await openBoard(page, boardState([]));
  await page.click('#create-story');
  await page.fill('#story-title', 'Lang');
  await page.evaluate(() => { document.querySelector('#story-description').textContent = 'x'.repeat(10001); });
  await page.click('#story-form button[type=submit]');
  await expect(page.locator('#story-error')).toContainText('10.001 von höchstens 10.000');
  await expect(page.locator('.ticket')).toHaveCount(0);
});

test('Eintragstyp: Standard ist Aufgabe, Typ wird mit Symbol angezeigt und lässt sich ändern', async ({ page }) => {
  await openBoard(page);
  await page.click('#create-story');
  await expect(page.locator('#story-type')).toHaveValue('task');
  await page.fill('#story-title', 'Link kaputt');
  await page.selectOption('#story-type', 'bug');
  await page.click('#story-form button[type=submit]');
  const ticket = page.locator('.ticket').first();
  await expect(ticket.locator('.type-label')).toHaveText('Bug');
  await expect(ticket.locator('.type-label svg path')).not.toHaveCount(0);
  await expect(ticket).toHaveAttribute('aria-label', 'Bug: Link kaputt, priority Normal');
  expect((await stored(page)).projects[0].tasks[0].type).toBe('bug');

  await ticket.locator('[data-action=edit-task]').click();
  await expect(page.locator('#story-type')).toHaveValue('bug');
  await page.selectOption('#story-type', 'idea');
  await page.click('#story-form button[type=submit]');
  await expect(ticket.locator('.type-label')).toHaveText('Idea');

  await openSettings(page);
  await page.click('[data-language=de]');
  await page.click('#close-settings');
  await expect(ticket.locator('.type-label')).toHaveText('Idee');
});

test('Eintragstyp: ältere Einträge ohne Typ erscheinen als Aufgabe ohne Fehlermeldung', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Alt', description: '', columnId: 'backlog' }]));
  await expect(page.locator('.type-label')).toHaveText('Aufgabe');
  await expect(page.locator('.notice')).toHaveCount(0);
});

function filterBoard() {
  const T = (id, type, columnId) => ({ id, type, title: `${type} ${id}`, description: '', priority: 'normal', columnId });
  return boardState([T('1', 'bug', 'backlog'), T('2', 'task', 'backlog'), T('3', 'bug', 'done'), T('4', 'idea', 'backlog'), T('5', 'story', 'done'), T('6', 'task', 'done')]);
}

const chip = (page, value) => page.locator(`.filter-chip[data-filter=${value}]`);

test('Filter: "Alle" vorne, kein Wort davor, Typen einzeln und kombiniert', async ({ page }) => {
  await openBoard(page, { ...filterBoard(), language: 'en' });
  await expect(page.locator('#filter-bar')).not.toContainText('Show');
  await expect(page.locator('.filter-chip').first()).toHaveText('All6');
  await expect(chip(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'bug')).toHaveText('Bug2');
  await expect(page.locator('.filter-status')).toHaveText('6 of 6 entries shown');

  await chip(page, 'bug').click();
  await expect(chip(page, 'all')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.ticket')).toHaveCount(2);
  await expect(page.locator('.filter-status')).toHaveText('2 of 6 entries shown');
  await expect(page.locator('.column').first().locator('.count')).toHaveText('1 / 3');

  await chip(page, 'task').click();
  await expect(page.locator('.ticket')).toHaveCount(4);
  await chip(page, 'task').click();
  await chip(page, 'bug').click();
  await expect(chip(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ticket')).toHaveCount(6);
  await expect(page.locator('.filter-status')).toHaveText('6 of 6 entries shown');

  await chip(page, 'idea').click();
  await expect(page.locator('.column').nth(1).locator('.empty-state')).toHaveText('No matching entries. 3 are hidden by the filter.');
  await chip(page, 'all').click();
  await expect(page.locator('.ticket')).toHaveCount(6);

  for (const type of ['task', 'story', 'bug', 'idea']) await chip(page, type).click();
  await expect(chip(page, 'all')).toHaveAttribute('aria-pressed', 'true');
});

test('Filter: wird je Projekt gespeichert und bleibt nach dem Neuladen erhalten', async ({ page }) => {
  await openBoard(page, filterBoard());
  await page.click('#create-project');
  await page.fill('#project-title', 'Zweites');
  await page.click('#project-form button[type=submit]');
  await chip(page, 'idea').click();
  await page.locator('.project-tab').first().click();
  await chip(page, 'bug').click();
  await page.reload();
  await expect(chip(page, 'bug')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ticket')).toHaveCount(2);
  await expect(chip(page, 'all')).toHaveText('Alle6');
  await page.locator('.project-tab').nth(1).click();
  await expect(chip(page, 'idea')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'bug')).toHaveAttribute('aria-pressed', 'false');
  const data = await stored(page);
  expect(data.projects.map((project) => project.filter.types)).toEqual([['bug'], ['idea']]);
});

test('Filter: neuer Eintrag eines ausgeblendeten Typs bleibt sichtbar', async ({ page }) => {
  await openBoard(page, filterBoard());
  await chip(page, 'bug').click();
  await createStory(page, 'Neue Aufgabe');
  await expect(page.locator('.ticket h3', { hasText: 'Neue Aufgabe' })).toBeVisible();
  await expect(chip(page, 'task')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'bug')).toHaveAttribute('aria-pressed', 'true');
});

test('Neuer Eintrag: geöffnetes Projekt ist vorausgewählt und wird verwendet', async ({ page }) => {
  await openBoard(page);
  await page.click('#create-project');
  await page.fill('#project-title', 'Website');
  await page.click('#project-form button[type=submit]');
  await page.click('#create-story');
  await expect(page.locator('#story-project option:checked')).toHaveText('Website');
  await page.fill('#story-title', 'Für Website');
  await page.click('#story-form button[type=submit]');
  const data = await stored(page);
  expect(data.projects[1].tasks.map((task) => task.title)).toEqual(['Für Website']);
  expect(data.projects[0].tasks).toEqual([]);
});

test('Neuer Eintrag: Tab springt vom Titel direkt in die Beschreibung', async ({ page }) => {
  await openBoard(page);
  await page.click('#create-story');
  await page.fill('#story-title', 'Mit Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('#story-description')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#story-title')).toBeFocused();
});

test('Strg+Enter öffnet einen neuen Eintrag, bei offenem Dialog passiert nichts', async ({ page }) => {
  await openBoard(page);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('#story-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('#story-title')).toBeFocused();
  await page.fill('#story-title', 'Nicht speichern');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.click('#story-description');
  await page.keyboard.type('Text');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('#story-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('#story-title')).toHaveValue('Nicht speichern');
  await expect(page.locator('#story-description')).toHaveText('Text');
  await expect(page.locator('.ticket')).toHaveCount(0);
  expect((await stored(page))?.projects[0].tasks ?? []).toEqual([]);
  await page.keyboard.press('Escape');
  await openSettings(page);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('#story-dialog')).toHaveJSProperty('open', false);
});

test('Knopf "Neuer Eintrag" zeigt das Tastenkürzel beim Darüberfahren, in beiden Sprachen', async ({ page }) => {
  await openBoard(page, boardState([]));
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || ''));
  await expect(page.locator('#create-story')).toHaveAttribute('title', `Neuer Eintrag (${mac ? 'Cmd' : 'Strg'}+Enter)`);
  await openBoard(page, boardState([], { language: 'en' }));
  await expect(page.locator('#create-story')).toHaveAttribute('title', `New entry (${mac ? 'Cmd' : 'Ctrl'}+Enter)`);
});

test('Escape schließt jeden Dialog, auch mit Eingaben', async ({ page }) => {
  await openBoard(page);
  for (const [opener, field] of [['#create-story', '#story-title'], ['#create-column', '#column-title'], ['#create-project', '#project-title'], ['#open-settings', null]]) {
    const dialog = page.locator('dialog[open]');
    await page.click(opener);
    await expect(dialog).toHaveCount(1);
    if (field) await page.fill(field, 'Entwurf');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  await page.click('#create-story');
  await page.click('#story-description');
  await page.keyboard.type('Text im Editor');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.locator('.ticket')).toHaveCount(0);
});

test('Projektreiter lassen sich mit den Pfeiltasten bedienen', async ({ page }) => {
  await openBoard(page);
  await page.click('#create-project');
  await page.fill('#project-title', 'Website');
  await page.click('#project-form button[type=submit]');
  await page.locator('.project-tab').first().click();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.project-tab[aria-selected=true]')).toContainText('Website');
  await expect(page.locator('.project-tab[aria-selected=true]')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.locator('.project-tab[aria-selected=true]')).toContainText('General');
  await expect(page.locator('[role=tablist] [tabindex="0"]')).toHaveCount(1);
});

test('Export und Import stellen das Board wieder her', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Sichern', description: '<b>wichtig</b>', columnId: 'backlog', priority: 'high' }]));
  await openSettings(page);
  const downloadPromise = page.waitForEvent('download');
  await page.click('#export-board');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^arbeitsboard-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(page.locator('#settings-status')).toContainText('Export gestartet');
  const exported = await download.path();
  await page.click('#close-settings');

  await page.click('[data-action=delete-task][data-id=a]');
  await confirmQuestion(page);
  await expect(page.locator('.ticket')).toHaveCount(0);

  await openSettings(page);
  const chooserPromise = page.waitForEvent('filechooser');
  await page.click('#import-board');
  await (await chooserPromise).setFiles(exported);
  await confirmQuestion(page);
  await expect(page.locator('#settings-status')).toContainText('importiert');
  await page.click('#close-settings');
  await expect(page.locator('.ticket h3')).toHaveText(['Sichern']);
  const backup = JSON.parse(await page.evaluate((key) => localStorage.getItem(`${key}.backup`), KEY));
  expect(backup.projects[0].tasks).toEqual([]);
});

test('Import einer ungültigen Datei wird abgelehnt', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Bleibt', description: '', columnId: 'backlog' }]));
  await openSettings(page);
  await page.setInputFiles('#import-file', { name: 'falsch.json', mimeType: 'application/json', buffer: Buffer.from('[1,2,3]') });
  await expect(page.locator('#settings-status.is-error')).toContainText('falsch.json');
  await page.click('#close-settings');
  await expect(page.locator('.ticket h3')).toHaveText(['Bleibt']);
});

async function openEditor(page) {
  await openBoard(page);
  await page.click('#create-story');
  await page.fill('#story-title', 'Format');
  await page.click('#story-description');
}

const savedDescription = async (page) => {
  await page.click('#story-form button[type=submit]');
  return (await stored(page)).projects[0].tasks[0].description;
};

test('Editor: Werkzeugleiste formatiert ohne execCommand', async ({ page }) => {
  await page.addInitScript(() => {
    Document.prototype.execCommand = () => { throw new Error('execCommand aufgerufen'); };
  });
  await openEditor(page);
  await page.keyboard.type('Hallo');
  await page.keyboard.press('ControlOrMeta+a');
  await page.click('[data-command=bold]');
  await page.click('[data-command=color][data-value="#b7352a"]');
  await page.click('[data-command=list]');
  expect(await savedDescription(page)).toBe('<ul><li><b><font color="#b7352a">Hallo</font></b></li></ul>');
});

test('Editor: Tastenkürzel, Weiterschreiben in Fett und Rückgängig', async ({ page }) => {
  await openEditor(page);
  await page.keyboard.type('Hallo ');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('Welt');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('!');
  await expect(page.locator('#story-description b')).toHaveText(/^\u200B?Welt$/);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+i');
  await expect(page.locator('#story-description i')).not.toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#story-description i')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+u');
  // Browsers store a typed trailing space as &nbsp;, so both forms are fine.
  expect(await savedDescription(page)).toMatch(/^Hallo(&nbsp;| )<b>Welt<\/b>!$/);
});

test('Editor: Einfügen aus der Zwischenablage ergibt reinen Text', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openEditor(page);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/html', '<img src=x onerror="window.__xss=1"><b>fett</b>');
    data.setData('text/plain', 'Zeile 1\nZeile 2');
    document.querySelector('#story-description').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  expect(await savedDescription(page)).toBe('Zeile 1<br>Zeile 2');
});

test('Hineingezogenes HTML landet im Editor nur als Text', async ({ page }) => {
  await openBoard(page);
  await page.click('#create-story');
  await page.evaluate(() => {
    const editor = document.querySelector('#story-description');
    const data = new DataTransfer();
    data.setData('text/html', '<img src=x onerror="window.__xss=1"><b>fett</b>');
    data.setData('text/plain', 'nur Text');
    const bounds = editor.getBoundingClientRect();
    editor.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, clientX: bounds.left + 10, clientY: bounds.top + 10 }));
  });
  await expect(page.locator('#story-description')).toHaveText('nur Text');
  expect(await page.locator('#story-description *').count()).toBe(0);
});

test('Tickets lassen sich per Drag and Drop verschieben', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Ziehen', description: '', columnId: 'backlog' }]));
  // Real mouse movements in several steps, as a person drags.
  const source = await page.locator('.ticket[data-task-id=a] h3').boundingBox();
  const target = await page.locator('[data-task-list=done]').boundingBox();
  await page.mouse.move(source.x + 20, source.y + 5);
  await page.mouse.down();
  await page.mouse.move(source.x + 60, source.y + 10, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + 40, { steps: 10 });
  await page.mouse.up();
  expect((await stored(page)).projects[0].tasks[0].columnId).toBe('done');
  // A drag is no click on the card.
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('Spalten lassen sich am Kopf per Drag and Drop und mit den Pfeiltasten verschieben', async ({ page }) => {
  const state = boardState([{ id: 'a', title: 'Eintrag', description: '', columnId: 'backlog' }]);
  state.projects[0].columns.push({ id: 'review', title: 'Review', color: '#2f6fb3', done: false });
  await openBoard(page, state);
  const order = async () => (await stored(page)).projects[0].columns.map((column) => column.id);
  // The arrow buttons in the footer are gone.
  await expect(page.locator('[data-action^="move-column"]')).toHaveCount(0);

  // Drag the first column onto the right half of the last column: it goes to the end.
  const source = await page.locator('.column[data-column-id=backlog] .column-heading').boundingBox();
  const target = await page.locator('.column[data-column-id=review]').boundingBox();
  await page.mouse.move(source.x + 10, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + 40, source.y + 20, { steps: 5 });
  await page.mouse.move(target.x + target.width * 0.75, target.y + 200, { steps: 10 });
  await page.mouse.up();
  expect(await order()).toEqual(['done', 'review', 'backlog']);
  // The grab area is the whole header except the + button: its left edge and the empty space count too.
  const header = await page.locator('.column[data-column-id=done] .column-header').boundingBox();
  const grabArea = await page.locator('.column[data-column-id=done] .column-heading').boundingBox();
  const add = await page.locator('.column[data-column-id=done] .column-add').boundingBox();
  expect(grabArea.x).toBeLessThanOrEqual(header.x + 1);
  expect(grabArea.y).toBeLessThanOrEqual(header.y + 1);
  expect(grabArea.height).toBeGreaterThanOrEqual(header.height - 2);
  expect(grabArea.x + grabArea.width).toBeGreaterThanOrEqual(add.x - 14);
  // The entry moved with its column, and no dialog opened.
  expect((await stored(page)).projects[0].tasks[0].columnId).toBe('backlog');
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  // Drag the last column onto the left half of the first column: it goes to the front.
  const again = await page.locator('.column[data-column-id=backlog] .column-heading').boundingBox();
  const first = await page.locator('.column[data-column-id=done]').boundingBox();
  await page.mouse.move(again.x + 10, again.y + again.height / 2);
  await page.mouse.down();
  await page.mouse.move(again.x - 30, again.y + 20, { steps: 5 });
  await page.mouse.move(first.x + first.width * 0.25, first.y + 200, { steps: 10 });
  await page.mouse.up();
  expect(await order()).toEqual(['backlog', 'done', 'review']);
  await expect(page.locator('.is-column-drop-before, .is-column-drop-after, .is-column-dragging')).toHaveCount(0);

  // An entry dropped on a column heading does not move the column.
  const ticket = await page.locator('.ticket[data-task-id=a] h3').boundingBox();
  const heading = await page.locator('.column[data-column-id=review] .column-heading').boundingBox();
  await page.mouse.move(ticket.x + 20, ticket.y + 5);
  await page.mouse.down();
  await page.mouse.move(ticket.x + 60, ticket.y + 10, { steps: 5 });
  await page.mouse.move(heading.x + 10, heading.y + heading.height / 2, { steps: 10 });
  await page.mouse.up();
  expect(await order()).toEqual(['backlog', 'done', 'review']);

  // Keyboard: arrow keys on the focused heading move the column, the focus stays on it.
  await page.locator('.column[data-column-id=backlog] .column-heading').focus();
  await page.keyboard.press('ArrowRight');
  expect(await order()).toEqual(['done', 'backlog', 'review']);
  await expect(page.locator('.column[data-column-id=backlog] .column-heading')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  expect(await order()).toEqual(['backlog', 'done', 'review']);

  // The + button in the column header still creates an entry in that column.
  await page.locator('.column[data-column-id=review] .column-add').click();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
});

function projectsState() {
  const state = boardState([{ id: 'a', title: 'Eintrag', description: '', columnId: 'backlog' }]);
  const columns = state.projects[0].columns;
  state.projects.push(
    { id: 'p1', title: 'Website', columns, tasks: [] },
    { id: 'p2', title: 'Umzug', columns, tasks: [] }
  );
  return state;
}

async function dragTab(page, fromId, toId, side) {
  const source = await page.locator(`.project-tab[data-project-id=${fromId}]`).boundingBox();
  const target = await page.locator(`.project-tab[data-project-id=${toId}]`).boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + source.width / 2 + 10, source.y + source.height / 2, { steps: 3 });
  await page.mouse.move(target.x + target.width * (side === 'before' ? 0.2 : 0.8), target.y + target.height / 2, { steps: 10 });
  await page.mouse.up();
}

test('Projektreiter lassen sich per Drag and Drop und mit Umschalt+Pfeiltaste verschieben, auch der erste', async ({ page }) => {
  await openBoard(page, projectsState());
  const order = async () => (await stored(page)).projects.map((project) => project.id);
  // The first tab moves to the end.
  await dragTab(page, 'general', 'p2', 'after');
  expect(await order()).toEqual(['p1', 'p2', 'general']);
  // A drag is no click: the open project stays the same.
  expect((await stored(page)).activeProjectId).toBe('general');
  await expect(page.locator('.is-tab-drop-before, .is-tab-drop-after, .is-tab-dragging')).toHaveCount(0);
  // The last tab moves to the front.
  await dragTab(page, 'p2', 'p1', 'before');
  expect(await order()).toEqual(['p2', 'p1', 'general']);
  // A plain click still opens a project.
  await page.locator('.project-tab[data-project-id=p1]').click();
  expect((await stored(page)).activeProjectId).toBe('p1');
  // Keyboard: Shift+Arrow moves the tab, the focus stays on it.
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await order()).toEqual(['p1', 'p2', 'general']);
  await expect(page.locator('.project-tab[data-project-id=p1]')).toBeFocused();
  // The order stays after reloading.
  await page.reload();
  await expect(page.locator('.project-tab')).toHaveText(['Website (0)', 'Umzug (0)', 'Allgemein (1)']);
});

test('Projekte: jedes Projekt ist löschbar und umbenennbar, auch das letzte', async ({ page }) => {
  await openBoard(page, projectsState());
  const ids = async () => (await stored(page)).projects.map((project) => project.id);
  // The default project can be edited; its name is shown in the chosen language.
  await expect(page.locator('#edit-project')).toBeVisible();
  await page.click('#edit-project');
  await expect(page.locator('#project-title')).toHaveValue('Allgemein');
  await page.fill('#project-title', 'Privat');
  await page.click('#project-form button[type=submit]');
  await expect(page.locator('.project-tab').first()).toHaveText('Privat (1)');
  // The default project can be deleted; the tab to its left or the first tab opens.
  await page.click('#delete-project');
  await confirmQuestion(page);
  expect(await ids()).toEqual(['p1', 'p2']);
  expect((await stored(page)).activeProjectId).toBe('p1');
  await page.locator('.project-tab[data-project-id=p2]').click();
  await page.click('#delete-project');
  await confirmQuestion(page);
  expect(await ids()).toEqual(['p1']);
  expect((await stored(page)).activeProjectId).toBe('p1');
  // The last project can be deleted too; the board is empty then.
  await page.click('#delete-project');
  await confirmQuestion(page);
  expect(await ids()).toEqual([]);
  expect((await stored(page)).activeProjectId).toBeNull();
  await expect(page.locator('.project-tab')).toHaveCount(0);
  await expect(page.locator('.board-empty')).toBeVisible();
  await expect(page.locator('#filter-bar')).toBeHidden();
  await expect(page.locator('#project-actions')).toBeHidden();
  await expect(page.locator('#create-story')).toBeDisabled();
  await expect(page.locator('#create-column')).toBeDisabled();
  // Ctrl+Enter opens no entry dialog without a project.
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  // After reloading the board stays empty, no default project comes back.
  await page.reload();
  await expect(page.locator('.board-empty')).toBeVisible();
  expect(await ids()).toEqual([]);
  // The button in the empty board creates a new project with columns.
  await page.locator('.board-empty button').click();
  await page.fill('#project-title', 'Neu');
  await page.click('#project-form button[type=submit]');
  await expect(page.locator('.project-tab')).toHaveText(['Neu (0)']);
  await expect(page.locator('.board-empty')).toHaveCount(0);
  await expect(page.locator('.column')).not.toHaveCount(0);
  await expect(page.locator('#create-story')).toBeEnabled();
});

test('Einträge: keine Pfeilknöpfe mehr, Umschalt+Pfeiltaste verschiebt in die Nachbarspalte', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Tastatur', description: '', columnId: 'backlog' }]));
  await expect(page.locator('[data-action^="move-task"]')).toHaveCount(0);
  const column = async () => (await stored(page)).projects[0].tasks[0].columnId;
  await page.locator('.ticket[data-task-id=a] .ticket-title').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await column()).toBe('backlog');
  await page.keyboard.press('Shift+ArrowRight');
  expect(await column()).toBe('done');
  await expect(page.locator('.ticket[data-task-id=a] .ticket-title')).toBeFocused();
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await column()).toBe('backlog');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('Mauszeiger: Greifhand bei allem, was sich ziehen lässt, Zeigefinger bei Knöpfen', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Zeiger', description: 'Text https://example.org', columnId: 'backlog' }]));
  const cursor = (selector) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).cursor);
  for (const selector of ['.ticket', '.ticket-title', '.ticket-description', '.ticket-meta', '.column-heading', '.project-tab']) {
    expect(await cursor(selector), selector).toBe('grab');
  }
  for (const selector of ['.ticket-actions button', '.column-add', '.ticket-description a', '#create-story']) {
    expect(await cursor(selector), selector).toBe('pointer');
  }
});

test('Einträge: beim Ziehen zeigt ein Balken die Zielposition, auch am Ende der Spalte', async ({ page }) => {
  // All entries must be on screen to be reached with the mouse.
  await page.setViewportSize({ width: 1280, height: 1400 });
  const T = (id) => ({ id, title: `T${id}`, description: '', columnId: 'backlog' });
  await openBoard(page, boardState([T('1'), T('2'), T('3')]));
  const line = page.locator('.task-list.has-drop-line');
  const lineY = () => line.evaluate((list) => list.getBoundingClientRect().top + parseFloat(list.style.getPropertyValue('--drop-line-y')));
  const box = (id) => page.locator(`.ticket[data-task-id="${id}"]`).boundingBox();
  const source = await box('3');
  const first = await box('1');
  const second = await box('2');
  await page.mouse.move(source.x + 20, source.y + 20);
  await page.mouse.down();
  await page.mouse.move(source.x + 40, source.y + 30, { steps: 5 });
  // Upper half of the second entry: the line sits in the gap between the first and the second.
  await page.mouse.move(second.x + 40, second.y + 20, { steps: 8 });
  await expect(line).toHaveCount(1);
  const y = await lineY();
  expect(y).toBeGreaterThan(first.y + first.height - 2);
  expect(y).toBeLessThan(second.y);
  // Below the last entry: the line sits after it.
  const list = await page.locator('[data-task-list=backlog]').boundingBox();
  await page.mouse.move(list.x + 40, list.y + list.height - 10, { steps: 8 });
  await expect(line).toHaveCount(1);
  expect(await lineY()).toBeGreaterThan(second.y + second.height);
  // Drop between the first and the second entry.
  await page.mouse.move(second.x + 40, second.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.task-list.has-drop-line')).toHaveCount(0);
  expect((await stored(page)).projects[0].tasks.filter((task) => task.columnId === 'backlog').map((task) => task.id)).toEqual(['1', '3', '2']);
});

test('Einträge: in einer sortierten Ansicht erscheint kein Positionsbalken', async ({ page }) => {
  // All entries must be on screen to be reached with the mouse.
  await page.setViewportSize({ width: 1280, height: 1400 });
  const T = (id, priority) => ({ id, title: `T${id}`, description: '', columnId: 'backlog', priority });
  await openBoard(page, boardState([T('1', 'low'), T('2', 'critical')]));
  await page.selectOption('#sort-select', 'priority');
  const source = await page.locator('.ticket[data-task-id="1"]').boundingBox();
  const target = await page.locator('[data-task-list=done]').boundingBox();
  await page.mouse.move(source.x + 20, source.y + 20);
  await page.mouse.down();
  await page.mouse.move(source.x + 40, source.y + 30, { steps: 5 });
  await page.mouse.move(target.x + 40, target.y + 40, { steps: 8 });
  await page.mouse.move(target.x + 60, target.y + 60, { steps: 4 });
  await expect(page.locator('.task-list.has-drop-line')).toHaveCount(0);
  await page.mouse.up();
  // The entry still lands in the other column.
  expect((await stored(page)).projects[0].tasks.find((task) => task.id === '1').columnId).toBe('done');
});

test('Rückfrage: eigenes Fenster statt Browserfenster, Abbrechen ist vorausgewählt, Escape und Klick daneben brechen ab', async ({ page }) => {
  // No plain browser window may appear any more.
  page.removeAllListeners('dialog');
  const browserWindows = [];
  page.on('dialog', (dialog) => { browserWindows.push(dialog.message()); dialog.dismiss(); });
  await openBoard(page, boardState([{ id: 'a', title: 'Weg', description: '', columnId: 'backlog' }]));
  const count = async () => (await stored(page)).projects[0].tasks.length;

  await page.click('[data-action=delete-task][data-id=a]');
  await expect(page.locator('#confirm-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('#confirm-title')).toHaveText('Eintrag löschen');
  await expect(page.locator('#confirm-message')).toHaveText('Eintrag "Weg" wirklich löschen?');
  await expect(page.locator('#confirm-ok')).toHaveText('Löschen');
  // The focus starts on Cancel: Enter deletes nothing.
  await expect(page.locator('#confirm-cancel')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#confirm-dialog')).toHaveJSProperty('open', false);
  expect(await count()).toBe(1);

  // Escape cancels.
  await page.click('[data-action=delete-task][data-id=a]');
  await page.keyboard.press('Escape');
  await expect(page.locator('#confirm-dialog')).toHaveJSProperty('open', false);
  expect(await count()).toBe(1);

  // A click beside the window cancels.
  await page.click('[data-action=delete-task][data-id=a]');
  await page.mouse.click(5, 5);
  await expect(page.locator('#confirm-dialog')).toHaveJSProperty('open', false);
  expect(await count()).toBe(1);

  // A click on Delete deletes.
  await page.click('[data-action=delete-task][data-id=a]');
  await page.click('#confirm-ok');
  await expect.poll(count).toBe(0);
  expect(browserWindows).toEqual([]);
});

// --- Fälligkeitsdatum, Suche, Anlegen in einer Spalte, Farbschema -------------

function isoDate(offsetDays) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test('Fälligkeit: steht im Kopf der Karte, heute, morgen, überfällig und später unterschiedlich', async ({ page }) => {
  const T = (id, due, columnId = 'backlog') => ({ id, title: `T${id}`, description: '', columnId, due });
  await openBoard(page, { ...boardState([T('a', isoDate(0)), T('b', isoDate(1)), T('c', isoDate(-3)), T('d', '2030-01-15'), T('e', isoDate(-3), 'done')]), language: 'en' });
  const due = (id) => page.locator(`.ticket[data-task-id=${id}] .ticket-meta .ticket-due`);
  await expect(due('a')).toHaveText('Today');
  await expect(due('a')).toHaveClass(/is-soon/);
  await expect(due('b')).toHaveText('Tomorrow');
  await expect(due('c')).toHaveClass(/is-overdue/);
  await expect(due('c')).toHaveAttribute('title', /^Overdue since /);
  await expect(due('d')).toHaveText('15 Jan 2030');
  await expect(due('d')).toHaveAttribute('title', 'Due 15 Jan 2030');
  await expect(due('d')).not.toHaveClass(/is-soon|is-overdue/);
  // In a done column nothing is highlighted any more.
  await expect(due('e')).not.toHaveClass(/is-overdue/);
  // No word in front of the date on the card.
  expect(await page.locator('.ticket-due').allTextContents()).not.toContainEqual(expect.stringMatching(/Due|Overdue/));
  await expect(page.locator('.ticket[data-task-id=c]')).toHaveAttribute('aria-label', /Overdue since/);
});

test('Fälligkeit: Datum im Dialog setzen, auf Deutsch anzeigen und wieder entfernen', async ({ page }) => {
  await openBoard(page, boardState([]));
  await page.click('#create-story');
  await page.fill('#story-title', 'Mit Termin');
  await page.fill('#story-due', '2030-01-15');
  await page.click('#story-form button[type=submit]');
  await expect(page.locator('.ticket-meta .ticket-due')).toHaveText('15. Jan. 2030');
  expect((await stored(page)).projects[0].tasks[0].due).toBe('2030-01-15');
  await page.click('[data-action=edit-task]');
  await expect(page.locator('#story-due')).toHaveValue('2030-01-15');
  await page.fill('#story-due', '');
  await page.click('#story-form button[type=submit]');
  await expect(page.locator('.ticket-due')).toHaveCount(0);
  expect((await stored(page)).projects[0].tasks[0].due).toBe('');
});

function searchBoard() {
  const T = (id, type, title, description = '') => ({ id, type, title, description, columnId: 'backlog' });
  return {
    ...boardState([
      T('1', 'bug', 'Login schlägt fehl', 'Nur in <b>Safari</b>'),
      T('2', 'task', 'Domain einrichten'),
      T('3', 'task', 'Login-Seite gestalten'),
      T('4', 'idea', 'Dunkles Farbschema', 'Kontrast für Safari prüfen')
    ]),
    language: 'en'
  };
}

test('Suche: findet Titel und Beschreibung, kombiniert mit Typfilter, Escape leert', async ({ page }) => {
  await openBoard(page, searchBoard());
  await page.fill('#search-input', 'login');
  await expect(page.locator('.ticket h3')).toHaveText(['Login schlägt fehl', 'Login-Seite gestalten']);
  await expect(page.locator('#filter-status')).toHaveText('2 of 4 entries shown');
  await expect(page.locator('.column').first().locator('.count')).toHaveText('2 / 4');

  await page.fill('#search-input', 'safari');
  await expect(page.locator('.ticket h3')).toHaveText(['Login schlägt fehl', 'Dunkles Farbschema']);
  await page.fill('#search-input', 'safari login');
  await expect(page.locator('.ticket h3')).toHaveText(['Login schlägt fehl']);

  await page.fill('#search-input', 'login');
  await chip(page, 'task').click();
  await expect(page.locator('.ticket h3')).toHaveText(['Login-Seite gestalten']);
  await chip(page, 'all').click();

  await page.focus('#search-input');
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-input')).toHaveValue('');
  await expect(page.locator('.ticket')).toHaveCount(4);
});

test('Suche: wird je Projekt gespeichert, "/" springt ins Suchfeld', async ({ page }) => {
  await openBoard(page, searchBoard());
  await page.locator('body').click();
  await page.keyboard.press('/');
  await expect(page.locator('#search-input')).toBeFocused();
  await page.keyboard.type('domain');
  await expect(page.locator('.ticket h3')).toHaveText(['Domain einrichten']);
  await expect.poll(async () => (await stored(page)).projects[0].filter?.search).toBe('domain');
  await page.reload();
  await expect(page.locator('#search-input')).toHaveValue('domain');
  await expect(page.locator('.ticket')).toHaveCount(1);

  await page.click('#create-project');
  await page.fill('#project-title', 'Zweites');
  await page.click('#project-form button[type=submit]');
  await expect(page.locator('#search-input')).toHaveValue('');
  await page.locator('.project-tab').first().click();
  await expect(page.locator('#search-input')).toHaveValue('domain');
});

test('Suche: neuer Eintrag, der nicht passt, hebt die Suche auf und bleibt sichtbar', async ({ page }) => {
  await openBoard(page, searchBoard());
  await page.fill('#search-input', 'login');
  await createStory(page, 'Ganz etwas anderes');
  await expect(page.locator('#search-input')).toHaveValue('');
  await expect(page.locator('.ticket h3', { hasText: 'Ganz etwas anderes' })).toBeVisible();
});

test('Anlegen in einer Spalte: "+" setzt die Spalte vor, Spalte lässt sich im Dialog wechseln', async ({ page }) => {
  await openBoard(page, { ...boardState([]), language: 'en' });
  const add = page.locator('.column').nth(1).locator('[data-action=add-task]');
  await expect(add).toHaveAttribute('aria-label', 'New entry in Done');
  await add.click();
  await expect(page.locator('#story-column')).toHaveValue('done');
  await page.fill('#story-title', 'Schon erledigt');
  await page.click('#story-form button[type=submit]');
  expect((await stored(page)).projects[0].tasks[0].columnId).toBe('done');
  await expect(page.locator('.column').nth(1).locator('.ticket h3')).toHaveText(['Schon erledigt']);

  await page.click('[data-action=edit-task]');
  await page.selectOption('#story-column', 'backlog');
  await page.click('#story-form button[type=submit]');
  await expect(page.locator('.column').first().locator('.ticket h3')).toHaveText(['Schon erledigt']);
});

test('Anlegen in einer Spalte: Projektwechsel im Dialog lädt dessen Spalten', async ({ page }) => {
  await openBoard(page, { ...boardState([]), language: 'en' });
  await page.click('#create-project');
  await page.fill('#project-title', 'Zweites');
  await page.click('#project-form button[type=submit]');
  await page.locator('.project-tab').first().click();
  await page.click('#create-story');
  await expect(page.locator('#story-column option')).toHaveText(['Backlog', 'Done']);
  await page.selectOption('#story-project', { label: 'Zweites' });
  await expect(page.locator('#story-column option')).toHaveText(['Backlog', 'In Work', 'Done']);
  await expect(page.locator('#story-column')).toHaveValue('backlog');
});

const background = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test('Farbschema: Hell ist Standard, auch wenn das Betriebssystem dunkel ist', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openBoard(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await background(page)).toBe('rgb(247, 244, 237)');
  await openSettings(page);
  await expect(page.locator('[data-theme-option=light]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.segmented').nth(1).locator('button')).toHaveText(['Light', 'Dark', 'System']);
});

test('Farbschema: Hell, Dunkel und Wie System, gespeichert über das Neuladen', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openBoard(page, { ...boardState([{ id: 'a', title: 'Schwarz', description: '<font color="#20251f">Text</font>', columnId: 'backlog' }]), language: 'en' });
  const light = await background(page);
  await openSettings(page);
  await expect(page.locator('[data-theme-option=light]')).toHaveAttribute('aria-pressed', 'true');
  await page.click('[data-theme-option=dark]');
  await page.click('#close-settings');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const dark = await background(page);
  expect(dark).not.toBe(light);
  // Text stored as "black" stays readable on the dark background.
  expect(await page.locator('.ticket-description font').evaluate((element) => getComputedStyle(element).color)).toBe('rgb(233, 231, 224)');
  await page.reload();
  expect(await background(page)).toBe(dark);

  await openSettings(page);
  await page.click('[data-theme-option=system]');
  await page.click('#close-settings');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /./);
  expect(await background(page)).toBe(light);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await background(page)).toBe(dark);

  await openSettings(page);
  await page.click('[data-theme-option=light]');
  await page.click('#close-settings');
  expect(await background(page)).toBe(light);
});

// --- Prioritätsfilter --------------------------------------------------------

function priorityBoard() {
  const T = (id, type, priority) => ({ id, type, priority, title: `${type} ${priority} ${id}`, description: '', columnId: 'backlog' });
  return { ...boardState([T('1', 'bug', 'critical'), T('2', 'task', 'critical'), T('3', 'bug', 'high'), T('4', 'task', 'normal'), T('5', 'idea', 'low')]), language: 'en' };
}

const priorityChip = (page, value) => page.locator(`.priority-chip[data-priority-filter=${value}]`);

test('Prioritätsfilter: nur kritische, kombiniert mit Typ, "Alle" setzt beides zurück', async ({ page }) => {
  await openBoard(page, priorityBoard());
  await expect(page.locator('.priority-chip')).toHaveText(['Critical2', 'High1', 'Normal1', 'Low1']);
  await priorityChip(page, 'critical').click();
  await expect(priorityChip(page, 'critical')).toHaveAttribute('aria-pressed', 'true');
  await expect(priorityChip(page, 'critical').locator('svg')).toHaveCount(1);
  await expect(chip(page, 'all')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.ticket')).toHaveCount(2);
  await expect(page.locator('#filter-status')).toHaveText('2 of 5 entries shown');

  await priorityChip(page, 'high').click();
  await expect(page.locator('.ticket')).toHaveCount(3);
  await chip(page, 'bug').click();
  await expect(page.locator('.ticket h3')).toHaveText(['bug critical 1', 'bug high 3']);

  await chip(page, 'all').click();
  await expect(page.locator('.ticket')).toHaveCount(5);
  await expect(page.locator('.priority-chip[aria-pressed=true]')).toHaveCount(0);
  await expect(chip(page, 'all')).toHaveAttribute('aria-pressed', 'true');
});

test('Prioritätsfilter: bleibt nach dem Neuladen, neuer Eintrag anderer Priorität bleibt sichtbar', async ({ page }) => {
  await openBoard(page, priorityBoard());
  await priorityChip(page, 'critical').click();
  await page.reload();
  await expect(priorityChip(page, 'critical')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ticket')).toHaveCount(2);
  expect((await stored(page)).projects[0].filter.priorities).toEqual(['critical']);
  await createStory(page, 'Normale Priorität');
  await expect(page.locator('.ticket h3', { hasText: 'Normale Priorität' })).toBeVisible();
  await expect(priorityChip(page, 'normal')).toHaveAttribute('aria-pressed', 'true');
});

// --- Name des Boards und Version ---------------------------------------------

test('Boardname: gilt für beide Sprachen, bleibt nach dem Neuladen, leer ergibt den Standardnamen', async ({ page }) => {
  await openBoard(page);
  await expect(page.locator('h1')).toHaveText('Work board');
  await expect(page.locator('h1')).not.toContainText('v0.');
  await openSettings(page);
  await expect(page.locator('#settings-version')).toHaveText(/^Version \d+\.\d+\.\d+$/);
  await expect(page.locator('#board-name-input')).toHaveAttribute('placeholder', 'Work board');
  await page.fill('#board-name-input', 'Team Alpha');
  await expect(page.locator('h1')).toHaveText('Team Alpha');
  await expect(page).toHaveTitle('Team Alpha');
  await page.click('[data-language=de]');
  await expect(page.locator('h1')).toHaveText('Team Alpha');
  await expect(page.locator('#settings-version')).toHaveText(/^Version /);
  await page.click('#close-settings');
  await expect.poll(async () => (await stored(page)).boardName).toBe('Team Alpha');
  await page.reload();
  await expect(page.locator('h1')).toHaveText('Team Alpha');
  await expect(page).toHaveTitle('Team Alpha');

  await openSettings(page);
  await expect(page.locator('#board-name-input')).toHaveValue('Team Alpha');
  await page.fill('#board-name-input', '');
  await expect(page.locator('h1')).toHaveText('Arbeitsboard');
  await page.click('[data-language=en]');
  await expect(page.locator('h1')).toHaveText('Work board');
  await expect(page).toHaveTitle('Work board');
  await page.click('#close-settings');
  await expect.poll(async () => (await stored(page)).boardName).toBe('');
});

// --- Eintrag ansehen ----------------------------------------------------------

test('Ansehen: Klick auf den Titel zeigt den ganzen Eintrag, von dort geht es zum Bearbeiten', async ({ page }) => {
  const long = `<b>Anfang</b> ${'viel Text '.repeat(80)}<i>Ende</i>`;
  await openBoard(page, { ...boardState([{ id: 'a', type: 'bug', title: 'Langer Eintrag', description: long, priority: 'high', columnId: 'backlog', due: '2030-01-15' }]), language: 'en' });
  await expect(page.locator('.ticket-description')).toHaveClass(/is-truncated/);
  await page.click('.ticket-title');
  await expect(page.locator('#view-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('#view-title')).toHaveText('Langer Eintrag');
  await expect(page.locator('#view-location')).toHaveText('General · Backlog');
  await expect(page.locator('#view-meta .type-label')).toHaveText('Bug');
  await expect(page.locator('#view-meta .ticket-due')).toHaveText('Due 15 Jan 2030');
  await expect(page.locator('#view-description i')).toHaveText('Ende');
  await page.click('#view-edit');
  await expect(page.locator('#view-dialog')).toHaveJSProperty('open', false);
  await expect(page.locator('#story-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('#story-title')).toHaveValue('Langer Eintrag');
  await page.keyboard.press('Escape');
  await page.focus('.ticket-title');
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-dialog')).toHaveJSProperty('open', true);
  await page.keyboard.press('Escape');
  await expect(page.locator('#view-dialog')).toHaveJSProperty('open', false);
});

test('Ansehen: Klick auf die ganze Karte öffnet den Eintrag, Fußleiste und abgebrochener Zug nicht', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Ziehen', description: 'Text', columnId: 'backlog' }]));
  for (const area of ['.ticket-description', '.ticket-meta', '.ticket-title']) {
    await page.click(area);
    await expect(page.locator('#view-dialog'), area).toHaveJSProperty('open', true);
    await expect(page.locator('#view-title')).toHaveText('Ziehen');
    await page.keyboard.press('Escape');
    await expect(page.locator('#view-dialog')).toHaveJSProperty('open', false);
  }
  // Empty space in the footer next to the buttons opens nothing.
  const footer = await page.locator('.ticket-actions').boundingBox();
  await page.mouse.click(footer.x + 10, footer.y + footer.height / 2);
  // A drag that starts on the title or on the description and ends in the same column opens nothing.
  for (const area of ['.ticket-title', '.ticket-description']) {
    const box = await page.locator(area).boundingBox();
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 25, box.y + 5);
    await page.mouse.up();
  }
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('Links: Adressen in der Beschreibung sind auf der Karte und in der Ansicht anklickbar', async ({ page, context }) => {
  // No real network access during the test: the new tab gets a local answer.
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Ziel</title>' }));
  await openBoard(page);
  await page.click('#create-story');
  await page.fill('#story-title', 'Mit Link');
  await page.locator('#story-description').click();
  await page.keyboard.type('Siehe https://example.com/doku.');
  await page.click('#story-form button[type=submit]');
  expect((await stored(page)).projects[0].tasks[0].description).not.toContain('<a');
  const link = page.locator('.ticket-description a');
  await expect(link).toHaveText('https://example.com/doku');
  await expect(link).toHaveAttribute('href', 'https://example.com/doku');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await popup.waitForLoadState();
  expect(popup.url()).toBe('https://example.com/doku');
  await popup.close();
  // A click on the link opens no dialog of the board.
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.click('.ticket-title');
  const viewLink = page.locator('#view-description a');
  await expect(viewLink).toHaveAttribute('href', 'https://example.com/doku');
  const [second] = await Promise.all([page.waitForEvent('popup'), viewLink.click()]);
  await second.close();
  // In the editor the address stays plain text.
  await page.click('#view-edit');
  await expect(page.locator('#story-description a')).toHaveCount(0);
  await expect(page.locator('#story-description')).toHaveText('Siehe https://example.com/doku.');
});

test('Links: ein Zug, der auf einem Link beginnt, verschiebt die Karte', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Ziehen', description: 'https://example.com', columnId: 'backlog' }]));
  const source = await page.locator('.ticket-description a').boundingBox();
  const target = await page.locator('[data-task-list=done]').boundingBox();
  await page.mouse.move(source.x + 20, source.y + 5);
  await page.mouse.down();
  await page.mouse.move(source.x + 60, source.y + 10, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + 40, { steps: 10 });
  await page.mouse.up();
  expect((await stored(page)).projects[0].tasks[0].columnId).toBe('done');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

// --- Filter "Fällig" -----------------------------------------------------------

test('Fällig-Filter: zeigt überfällige, heute und morgen fällige Einträge, Zahl wird rot bei Überfälligem', async ({ page }) => {
  const T = (id, due, columnId = 'backlog') => ({ id, title: `T${id}`, description: '', columnId, due });
  await openBoard(page, { ...boardState([T('a', isoDate(-2)), T('b', isoDate(0)), T('c', isoDate(1)), T('d', isoDate(5)), T('e', ''), T('f', isoDate(-2), 'done')]), language: 'en' });
  const due = page.locator('.due-chip');
  await expect(due).toHaveText('Due3');
  await expect(due.locator('.filter-count')).toHaveClass(/is-alert/);
  await due.click();
  await expect(due).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ticket h3')).toHaveText(['Ta', 'Tb', 'Tc']);
  await expect(page.locator('#filter-status')).toHaveText('3 of 6 entries shown');
  await expect(chip(page, 'all')).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(page.locator('.due-chip')).toHaveAttribute('aria-pressed', 'true');
  await createStory(page, 'Ohne Datum');
  await expect(page.locator('.due-chip')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.ticket h3', { hasText: 'Ohne Datum' })).toBeVisible();
  await page.locator('.due-chip').click();
  await chip(page, 'all').click();
  await expect(page.locator('.due-chip')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.ticket')).toHaveCount(7);
});

test('Suche: das X im Suchfeld leert die Suche und erscheint nur mit Inhalt', async ({ page }) => {
  await openBoard(page, searchBoard());
  await expect(page.locator('#search-clear')).toBeHidden();
  await page.fill('#search-input', 'login');
  await expect(page.locator('.ticket')).toHaveCount(2);
  await expect(page.locator('#search-clear')).toBeVisible();
  await page.click('#search-clear');
  await expect(page.locator('#search-input')).toHaveValue('');
  await expect(page.locator('#search-input')).toBeFocused();
  await expect(page.locator('.ticket')).toHaveCount(4);
  await expect(page.locator('#search-clear')).toBeHidden();
});

// --- Spalte leeren -------------------------------------------------------------

test('Spalte leeren: jede Spalte, nach Rückfrage, auch ausgefilterte Einträge, andere Spalten bleiben', async ({ page }) => {
  page.removeAllListeners('dialog');
  const T = (id, columnId, type = 'task') => ({ id, type, title: `T${id}`, description: '', columnId });
  await openBoard(page, { ...boardState([T('1', 'backlog'), T('2', 'done'), T('3', 'done', 'bug'), T('4', 'done')]), language: 'en' });
  const clear = (column) => page.locator(`[data-action=clear-column][data-id=${column}]`);
  await page.click('[data-action=edit-column][data-id=done]');
  await page.fill('#column-title', 'Fertig');
  await page.click('#column-form button[type=submit]');
  await chip(page, 'bug').click();

  await clear('done').click();
  await expect(page.locator('#confirm-title')).toHaveText('Clear column');
  await expect(page.locator('#confirm-ok')).toHaveText('Clear');
  expect(await confirmQuestion(page, false)).toBe('Permanently delete all 3 entries in column "Fertig"?');
  expect((await stored(page)).projects[0].tasks).toHaveLength(4);

  await clear('done').click();
  await confirmQuestion(page);
  await expect.poll(async () => (await stored(page)).projects[0].tasks.map((task) => task.id)).toEqual(['1']);
  await expect(clear('done')).toBeDisabled();
  await expect(clear('backlog')).toBeEnabled();
});

// --- Sortieren -----------------------------------------------------------------

test('Sortieren: nach Fälligkeit und Priorität, eigene Reihenfolge bleibt gespeichert', async ({ page }) => {
  const T = (id, priority, due) => ({ id, title: `T${id}`, description: '', columnId: 'backlog', priority, due });
  await openBoard(page, { ...boardState([T('1', 'low', '2030-03-01'), T('2', 'critical', ''), T('3', 'normal', '2030-01-15'), T('4', 'critical', '2030-02-01')]), language: 'en' });
  const titles = () => page.locator('.column').first().locator('.ticket h3');
  await expect(titles()).toHaveText(['T1', 'T2', 'T3', 'T4']);
  await page.selectOption('#sort-select', 'due');
  await expect(titles()).toHaveText(['T3', 'T4', 'T1', 'T2']);
  await page.selectOption('#sort-select', 'priority');
  await expect(titles()).toHaveText(['T2', 'T4', 'T3', 'T1']);
  await page.reload();
  await expect(page.locator('#sort-select')).toHaveValue('priority');
  await expect(titles()).toHaveText(['T2', 'T4', 'T3', 'T1']);
  expect((await stored(page)).projects[0].tasks.map((task) => task.id)).toEqual(['1', '2', '3', '4']);
  await chip(page, 'all').click();
  await expect(page.locator('#sort-select')).toHaveValue('priority');
  await page.selectOption('#sort-select', 'manual');
  await expect(titles()).toHaveText(['T1', 'T2', 'T3', 'T4']);
});

// --- Zeiterfassung ------------------------------------------------------------

test('Zeiterfassung: standardmäßig aus, in den Einstellungen ein- und ausschaltbar, bleibt nach dem Neuladen', async ({ page }) => {
  await openBoard(page, boardState([{ id: 'a', title: 'Mit Zeit', columnId: 'backlog' }]));
  await expect(page.locator('.ticket-timer')).toHaveCount(0);
  await openSettings(page);
  await expect(page.locator('[data-time-tracking="off"]')).toHaveAttribute('aria-pressed', 'true');
  await page.click('[data-time-tracking="on"]');
  await expect(page.locator('[data-time-tracking="on"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ticket-timer .timer-value')).toHaveText('0:00:00');
  await expect(page.locator('.timer-reset')).toBeDisabled();
  expect((await stored(page)).timeTracking).toBe(true);
  await page.reload();
  await expect(page.locator('.ticket-timer')).toHaveCount(1);
  await openSettings(page);
  await page.click('[data-time-tracking="off"]');
  await expect(page.locator('.ticket-timer')).toHaveCount(0);
  expect((await stored(page)).timeTracking).toBe(false);
});

test('Zeiterfassung: starten, anhalten, weiterzählen nach dem Neuladen, Klick auf die Zeitleiste öffnet nichts', async ({ page }) => {
  const start = Date.now() - 65000;
  await openBoard(page, boardState([
    { id: 'a', title: 'Läuft', columnId: 'backlog', timeSpent: 120000, timerStart: start },
    { id: 'b', title: 'Steht', columnId: 'backlog', timeSpent: 0, timerStart: null }
  ], { timeTracking: true }));
  const first = page.locator('.ticket').nth(0);
  // The running timer continued while the page was closed: 2 minutes plus 65 seconds.
  await expect(first).toHaveClass(/is-timing/);
  await expect(first.locator('.timer-value')).toHaveText(/^0:03:0\d$/);
  await expect(first.locator('.timer-toggle')).toHaveAttribute('aria-label', 'Timer anhalten');
  // The display counts on.
  const before = await first.locator('.timer-value').textContent();
  await expect(first.locator('.timer-value')).not.toHaveText(before, { timeout: 3000 });
  await first.locator('.timer-display').click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await first.locator('.timer-toggle').click();
  await expect(first).not.toHaveClass(/is-timing/);
  await expect(first.locator('.timer-toggle')).toHaveAttribute('aria-label', 'Timer starten');
  await expect(first.locator('.timer-toggle')).toBeFocused();
  const data = (await stored(page)).projects[0].tasks[0];
  expect(data.timerStart).toBe(null);
  expect(data.timeSpent).toBeGreaterThanOrEqual(185000);
  // Paused: the time stands still.
  const paused = await first.locator('.timer-value').textContent();
  await page.waitForTimeout(1200);
  await expect(first.locator('.timer-value')).toHaveText(paused);
});

test('Zeiterfassung: es läuft immer nur ein Timer, auch über Projekte hinweg', async ({ page }) => {
  const data = boardState([{ id: 'a', title: 'Erster', columnId: 'backlog' }], { timeTracking: true });
  data.projects.push({ id: 'p2', title: 'Website', columns: [{ id: 'backlog', title: 'Backlog', done: false }], tasks: [{ id: 'x', title: 'Anderes Projekt', columnId: 'backlog', timeSpent: 0, timerStart: Date.now() - 5000 }] });
  await openBoard(page, data);
  await page.locator('.ticket .timer-toggle').click();
  await expect(page.locator('.ticket')).toHaveClass(/is-timing/);
  const saved = await stored(page);
  expect(saved.projects[0].tasks[0].timerStart).toEqual(expect.any(Number));
  expect(saved.projects[1].tasks[0].timerStart).toBe(null);
  expect(saved.projects[1].tasks[0].timeSpent).toBeGreaterThanOrEqual(5000);
});

test('Zeiterfassung: Zurücksetzen nach Rückfrage, Ausschalten hält laufende Timer an', async ({ page }) => {
  await openBoard(page, boardState([
    { id: 'a', title: 'Zurück', columnId: 'backlog', timeSpent: 2530000, timerStart: null },
    { id: 'b', title: 'Läuft', columnId: 'backlog', timeSpent: 0, timerStart: Date.now() - 10000 }
  ], { timeTracking: true }));
  await page.locator('.ticket').nth(0).locator('.timer-reset').click();
  expect(await confirmQuestion(page)).toBe('Erfasste Zeit (0:42:10) von "Zurück" wirklich auf 0 zurücksetzen?');
  await expect(page.locator('.ticket').nth(0).locator('.timer-value')).toHaveText('0:00:00');
  await expect(page.locator('.ticket').nth(0).locator('.timer-reset')).toBeDisabled();
  await openSettings(page);
  await page.click('[data-time-tracking="off"]');
  const task = (await stored(page)).projects[0].tasks[1];
  expect(task.timerStart).toBe(null);
  expect(task.timeSpent).toBeGreaterThanOrEqual(10000);
});

test('Zeiterfassung: in der Leseansicht starten, anhalten und zurücksetzen', async ({ page }) => {
  await openBoard(page, { ...boardState([{ id: 'a', title: 'Ansicht', columnId: 'backlog', timeSpent: 60000, timerStart: null }], { timeTracking: true }), language: 'en' });
  await page.click('.ticket-title');
  await expect(page.locator('#view-timer')).toBeVisible();
  await expect(page.locator('#view-timer-value')).toHaveText('0:01:00');
  await expect(page.locator('#view-timer-toggle')).toHaveText('Start');
  await page.click('#view-timer-toggle');
  await expect(page.locator('#view-timer')).toHaveClass(/is-running/);
  await expect(page.locator('#view-timer-toggle')).toHaveText('Pause');
  await expect(page.locator('.ticket')).toHaveClass(/is-timing/);
  await page.click('#view-timer-toggle');
  await expect(page.locator('#view-timer')).not.toHaveClass(/is-running/);
  await page.click('#view-timer-reset');
  await confirmQuestion(page);
  // The read view stays open below the question.
  await expect(page.locator('#view-dialog')).toHaveJSProperty('open', true);
  await expect(page.locator('#view-timer-value')).toHaveText('0:00:00');
  await expect(page.locator('#view-timer-reset')).toBeDisabled();
  await page.keyboard.press('Escape');
  await openSettings(page);
  await page.click('[data-time-tracking="off"]');
  await page.click('#close-settings');
  await page.click('.ticket-title');
  await expect(page.locator('#view-timer')).toBeHidden();
});

test('Zeiterfassung: in einer Erledigt-Spalte hält der Timer an und behält die Zeit, auf jedem Weg dorthin', async ({ page }) => {
  const running = (id, seconds) => ({ id, title: `Eintrag ${id}`, columnId: 'backlog', timeSpent: 60000, timerStart: Date.now() - seconds * 1000 });
  const task = async (id) => (await stored(page)).projects[0].tasks.find((item) => item.id === id);
  const expectPaused = async (id, atLeast) => {
    const data = await task(id);
    expect(data.columnId, id).toBe('done');
    expect(data.timerStart, id).toBe(null);
    expect(data.timeSpent, id).toBeGreaterThanOrEqual(atLeast);
  };

  // With the keyboard.
  await openBoard(page, boardState([running('a', 30)], { timeTracking: true }));
  await page.locator('.ticket[data-task-id=a] .ticket-title').focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expectPaused('a', 90000);
  await expect(page.locator('.ticket[data-task-id=a]')).not.toHaveClass(/is-timing/);

  // By drag and drop.
  await openBoard(page, boardState([running('b', 10)], { timeTracking: true }));
  const source = await page.locator('.ticket[data-task-id=b] h3').boundingBox();
  const target = await page.locator('[data-task-list=done]').boundingBox();
  await page.mouse.move(source.x + 20, source.y + 5);
  await page.mouse.down();
  await page.mouse.move(source.x + 60, source.y + 10, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + 40, { steps: 10 });
  await page.mouse.up();
  await expectPaused('b', 70000);

  // With the column selection in the edit dialog.
  await openBoard(page, boardState([running('c', 10)], { timeTracking: true }));
  await page.click('[data-action=edit-task][data-id=c]');
  await page.selectOption('#story-column', 'done');
  await page.click('#story-form button[type=submit]');
  await expectPaused('c', 70000);

  // Started again by hand in the done column, the timer keeps running and moves on from the kept time.
  await page.click('[data-action=toggle-timer][data-id=c]');
  const restarted = await task('c');
  expect(restarted.timerStart).toEqual(expect.any(Number));
  expect(restarted.timeSpent).toBeGreaterThanOrEqual(70000);
  await page.click('[data-action=edit-task][data-id=c]');
  await page.fill('#story-title', 'Umbenannt');
  await page.click('#story-form button[type=submit]');
  expect((await task('c')).timerStart).toEqual(expect.any(Number));

  // A column that is marked as done stops the timers in it; another column does not.
  await openBoard(page, boardState([running('d', 10)], { timeTracking: true }));
  await page.click('[data-action=edit-column][data-id=backlog]');
  await page.check('#column-done');
  await page.click('#column-form button[type=submit]');
  const marked = await task('d');
  expect(marked.timerStart).toBe(null);
  expect(marked.timeSpent).toBeGreaterThanOrEqual(70000);
});

// --- Ziehen mit dem Finger ------------------------------------------------------

async function touch(page) {
  const client = await page.context().newCDPSession(page);
  const send = (type, points) => client.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  return {
    async drag(from, to, holdMs) {
      await send('touchStart', [{ x: from.x, y: from.y }]);
      await page.waitForTimeout(holdMs);
      const steps = 8;
      for (let step = 1; step <= steps; step += 1) {
        await send('touchMove', [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }]);
        await page.waitForTimeout(16);
      }
      await send('touchEnd', []);
    }
  };
}

test.describe('Touch', () => {
  test.use({ hasTouch: true });

  test('langes Drücken verschiebt einen Eintrag, kurzes Wischen nicht', async ({ page }) => {
    await openBoard(page, boardState([{ id: 'a', title: 'Ziehen', description: 'Text', columnId: 'backlog' }]));
    const source = await page.locator('.ticket[data-task-id=a] .ticket-description').boundingBox();
    const target = await page.locator('[data-task-list=done]').boundingBox();
    const from = { x: source.x + 20, y: source.y + 5 };
    const to = { x: target.x + target.width / 2, y: target.y + 40 };
    const finger = await touch(page);

    // A quick vertical swipe is scrolling, not dragging.
    await finger.drag(from, { x: from.x, y: from.y + 80 }, 100);
    expect((await stored(page)).projects[0].tasks[0].columnId).toBe('backlog');
    await expect(page.locator('.drag-ghost')).toHaveCount(0);

    await finger.drag(from, to, 650);
    await expect.poll(async () => (await stored(page)).projects[0].tasks[0].columnId).toBe('done');
    await expect(page.locator('.drag-ghost')).toHaveCount(0);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  });
});
