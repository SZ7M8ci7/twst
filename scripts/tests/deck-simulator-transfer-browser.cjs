// Run with a Vite build directory or set TEST_URL to a local preview's exam-simulator page.
const assert = require('node:assert/strict');
const LZString = require('lz-string');
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browserName = process.env.TEST_BROWSER || 'chromium';
const cards = require('../../src/assets/chara.json');
const names = ['azul_dormitory', 'idia_birth5', 'grim_Blazing_Jewel', 'ortho_dormitory', 'vil_birth'];
const magic = [[1, 2], [2, 3], [1, 3], [1, 2], [1, 3]];
const deck = names.map((name, i) => ({
  name, id: cards.find(c => c.name === name).id, level: i ? 120 : 107, totsu: 4,
  magic1Lv: 6 + i, magic2Lv: 10, magic3Lv: 9,
  isM1Selected: magic[i].includes(1), isM2Selected: magic[i].includes(2), isM3Selected: magic[i].includes(3),
}));

async function fillStorage(page) {
  return page.evaluate(() => {
    let low = 0, high = 6 * 1024 * 1024;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      try { localStorage.setItem('filler', 'x'.repeat(mid)); low = mid; }
      catch (error) { if (error.name !== 'QuotaExceededError') throw error; high = mid; }
    }
    try { localStorage.setItem('cannot-fit', 'x'.repeat(1000)); }
    catch (error) { if (error.name === 'QuotaExceededError') return low; throw error; }
    throw Error('Expected the browser to reject a new transfer');
  });
}

async function snapshot(page) {
  return page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(key =>
    [key, key === 'filler' ? localStorage.getItem(key).length : localStorage.getItem(key)])));
}

async function openDeck(source, mode, expectedNames = names) {
  const opened = source.context().waitForEvent('page', { timeout: 15000 });
  await source.getByRole('button', { name: 'デッキシミュレータで開く', exact: true }).click();
  const destination = await Promise.race([opened, source.locator('.transfer-message').innerText().then(text => {
    throw Error(text);
  })]);
  await destination.waitForFunction(() => document.querySelector('.level-value-input')?.value === '107');
  assert.equal(await destination.evaluate(() => window.opener === null), true);
  const url = new URL(destination.url());
  assert.equal(url.searchParams.get('importExamDeck'), 'inline');
  const prefix = '#simulator-inline-v1-';
  assert.ok(url.hash.startsWith(prefix));
  const state = JSON.parse(LZString.decompressFromEncodedURIComponent(url.hash.slice(prefix.length)));
  assert.equal(state.mode, mode);
  assert.deepEqual(state.deckCharacters.map(c => c.name), expectedNames);
  assert.equal(await destination.evaluate(() => JSON.stringify(window.dataLayer).includes('simulator-inline-v1-')), false);
  return { destination, state };
}

async function checkDeck(page, selected = magic) {
  await page.waitForFunction(() => document.querySelector('.level-value-input')?.value === '107');
  assert.deepEqual(await page.locator('.level-value-input').evaluateAll(inputs => inputs.map(i => +i.value)), deck.map(c => c.level));
  assert.deepEqual(await page.locator('.totsu-select').evaluateAll(inputs => inputs.map(i => +i.value)), deck.map(c => c.totsu));
  assert.deepEqual(await page.locator('.magic-section').evaluateAll(rows => rows.map(row =>
    [...row.querySelectorAll('.mbutton.selected')].map(b => b.textContent.trim()))), selected.map(pair => pair.map(i => 'M' + i)));
  assert.deepEqual(await page.locator('.magic-section .level-select').evaluateAll(inputs => inputs.map(i => +i.value)),
    deck.flatMap(c => [c.magic1Lv, c.magic2Lv, c.magic3Lv]));
  assert.equal(await page.locator('.target-select-input').inputValue(), '対木');
  assert.equal(await page.locator('.router-view-container .v-alert').count(), 0);
}

async function checkReturnTrip(page) {
  const opened = page.context().waitForEvent('page');
  await page.getByRole('button', { name: '試験シミュ', exact: true }).click();
  const exam = await opened;
  await exam.getByTestId('deck-card-4').locator('img[alt="vil_birth"]').waitFor({ timeout: 10000 });
  assert.equal(new URL(exam.url()).searchParams.get('importDeck'), 'inline');
  assert.deepEqual(await exam.locator('.deck-card-image').evaluateAll(imgs => imgs.map(i => i.alt)), names);
  assert.deepEqual(await exam.locator('.level-field input').evaluateAll(inputs => inputs.map(i => +i.value)), deck.map(c => c.level));
  assert.deepEqual(await exam.locator('.deck-card').evaluateAll(rows => rows.map(row =>
    [...row.querySelectorAll('.magic-toggle.selected')].map(b => b.textContent.trim()))), magic.map(pair => pair.map(i => 'M' + i)));
  await exam.close();
}

async function checkResult(source) {
  await source.getByTestId('exam-details-open').click();
  // A short fight makes the used spells differ from the original deck selection.
  await source.locator('.exam-grid input[type=number]').fill('30000');
  await source.getByTestId('exam-details-close').click();
  await source.getByRole('tab', { name: 'シミュ', exact: true }).click();
  await source.locator('.run-field input').fill('200');
  await source.locator('.seed-field input').fill('12345');
  await source.getByTestId('run-simulation').click();
  const { destination, state } = await openDeck(source, 'result');
  const selected = state.deckCharacters.map(c => [1, 2, 3].filter(i => c['isM' + i + 'Selected']));
  const buffs = state.deckCharacters.flatMap(c => c.buffs);
  assert.notDeepEqual(selected, magic);
  assert.ok(buffs.length > 0 && buffs.every(b => b.isResultSnapshot));
  await checkDeck(destination, selected);
  assert.deepEqual(await destination.locator('.buff-section:not(.buddy-generated)').evaluateAll(rows =>
    rows.map(row => [...row.querySelectorAll('select')].map(select => select.value))),
  buffs.map(b => [b.magicOption, b.buffOption, b.powerOption, String(b.levelOption)]));
  return destination.url().length;
}

async function checkPartialDeck(source, target) {
  // A single legacy import without the newer ID map, with an empty middle slot.
  await source.evaluate(deckCharacters => {
    deckCharacters[2] = {};
    localStorage.setItem('twstExamSimulatorImport', JSON.stringify({ id: 'partial', deckCharacters }));
  }, deck);
  await source.goto(target + '?importDeck=partial');
  await source.getByTestId('deck-card-4').locator('img[alt="vil_birth"]').waitFor();
  const { destination } = await openDeck(source, 'deck', names.map((name, i) => i === 2 ? undefined : name));
  assert.deepEqual(await destination.locator('.level-value-input').evaluateAll(inputs => inputs.map(i => +i.value)),
    [107, 120, 0, 120, 120]);
  await destination.close();
}

async function run(browser, target) {
  const context = await browser.newContext({
    viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true, serviceWorkers: 'block',
  });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => { errors.push(error.message); console.error(error); }));
  await context.route('**/*', route => new URL(route.request().url()).origin === new URL(target).origin
    ? route.continue() : route.abort());
  const source = await context.newPage();
  await source.goto(new URL('/', target).href);
  await source.evaluate(deckCharacters => {
    const saved = { id: 'existing', deckCharacters, createdAt: new Date().toISOString() };
    localStorage.setItem('twstExamSimulatorImport', JSON.stringify({ version: 1, data: { imports: { existing: saved } } }));
    localStorage.setItem('twstDeckSimulatorImport', JSON.stringify({ version: 1, data: { imports: {
      existing: { ...saved, mode: 'deck', selectedAttribute: '対木' },
    } } }));
    localStorage.setItem('twst-hand-collection', JSON.stringify({ version: 1, data: { azul_dormitory: { level: 5, isOwned: true } } }));
    localStorage.setItem('twst_saved_decks', JSON.stringify({ version: 1, data: [saved] }));
    localStorage.setItem('twst_autosave_deck', JSON.stringify({ version: 1, data: saved }));
  }, deck);
  await source.goto(target + '?importDeck=existing');
  await source.getByTestId('deck-card-4').locator('img[alt="vil_birth"]').waitFor();
  const filler = await fillStorage(source);
  const before = await snapshot(source);
  const { destination } = await openDeck(source, 'deck');
  await checkDeck(destination);
  await destination.reload();
  await checkDeck(destination);
  await checkReturnTrip(destination);
  const resultURLLength = await checkResult(source);
  await source.getByRole('tab', { name: '編成', exact: true }).click();
  await source.locator('.deck-save-actions').getByRole('button', { name: '編成', exact: true }).click();
  await source.locator('.settings-save-row input').fill('quota test');
  await source.locator('.settings-save-btn').click();
  await source.locator('.settings-error-message').waitFor();
  assert.equal(await source.locator('.settings-deck-item').count(), 0);
  assert.equal(await source.locator('.settings-save-row input').inputValue(), 'quota test');
  const legacy = await context.newPage();
  await legacy.goto(new URL('/twst/sim?importExamDeck=existing', target).href);
  await checkDeck(legacy);
  await legacy.goto(new URL('/twst/sim?importExamDeck=inline#simulator-inline-v1-broken', target).href);
  await legacy.getByText('試験シミュレータの編成を復元できませんでした。').waitFor();
  assert.deepEqual(await snapshot(destination), before);

  // With space available, a duplicate must use current edits instead of the original fragment.
  await destination.evaluate(() => localStorage.removeItem('filler'));
  await source.locator('.settings-save-btn').click();
  await source.locator('.settings-deck-name').filter({ hasText: 'quota test' }).waitFor();
  await source.locator('.settings-delete-btn').click();
  await source.locator('.no-decks').waitFor();
  await checkPartialDeck(source, target);
  await destination.locator('.level-value-input').first().fill('101');
  const copyOpened = context.waitForEvent('page');
  await destination.getByRole('button', { name: '別タブ', exact: true }).click();
  const copy = await copyOpened;
  await copy.waitForFunction(() => document.querySelector('.level-value-input')?.value === '101');
  assert.equal(new URL(copy.url()).hash, '');
  await destination.reload();
  await checkDeck(destination);

  await context.addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage', 'indexedDB']) {
      Object.defineProperty(window, key, { get() { throw new DOMException('blocked', 'SecurityError'); } });
    }
  });
  await destination.reload();
  await checkDeck(destination);
  await checkReturnTrip(destination);
  assert.deepEqual(errors, []);
  console.log({ browserName, filler, deckURLLength: destination.url().length, resultURLLength, savedDataUnchanged: true });
}

(async () => {
  const directory = process.argv[2] || (!process.env.TEST_URL && 'dist');
  const site = directory && await (await import('vite')).preview({
    configFile: false, publicDir: false, envFile: false, build: { outDir: directory },
    preview: { host: '127.0.0.1', port: 0, open: false, cors: false },
    // Match the GitHub Pages path without changing module URLs in the browser.
    plugins: [{
      name: 'deck-transfer-preview',
      configurePreviewServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url.startsWith('/twst/assets/')) req.url = req.url.slice('/twst'.length);
          next();
        });
      },
    }],
  });
  try {
    const target = site ? 'http://127.0.0.1:' + site.httpServer.address().port + '/twst/exam-simulator' : process.env.TEST_URL;
    const executablePath = process.env[browserName.toUpperCase() + '_EXECUTABLE_PATH'];
    const browser = await playwright[browserName].launch({ headless: true, executablePath });
    try { await run(browser, target); }
    finally { await browser.close(); }
  } finally { if (site) await site.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
