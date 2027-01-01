import { chromium } from 'playwright-core';
import { join, resolve as absolute } from 'node:path';
import { copyFileSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { withReviewWeb, steps } from './review-web.js';
import { base, environment, scratch } from './harness.js';
import { demoPrograms } from '../src/demo-runner.js';
import { floorCapacity } from '../src/ui/studio-floor.js';
import assert from 'node:assert/strict';

// The web host, account, sessions and inline Messages endpoint belong to
// withReviewWeb's disposable fixture. Never accept an external server URL.
const scenario = process.env.QC_STUDIO_CASE ?? process.argv[2];
const desktop = scenario === '--polish' || scenario === '--panels';
const population = { '--room': 12, '--large': 24, '--archive': 52 }[scenario];
const seedChats = scenario === '--archive' ? 51 : scenario === '--large' ? 11 : 0;
async function smoke() {
  const { cache, executablePath } = demoPrograms();
  const profile = scratch();
  const { promise, resolve } = Promise.withResolvers();
  let phase = 'web boot';
  try {
    const checkClient = async ({ origin, cookie, fixtureHome }) => {
      assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      phase = 'launch';
      const context = await chromium.launchPersistentContext(join(profile, 'p'), {
        executablePath:
          executablePath ||
          (process.platform === 'win32'
            ? join(
                cache,
                'chromium_headless_shell-1248',
                'chrome-headless-shell-win64',
                'chrome-headless-shell.exe',
              )
            : chromium.executablePath()),
        headless: true,
        chromiumSandbox: true,
        timeout: 11000,
        viewport: { width: 1280, height: 800 },
        hasTouch: !desktop,
        isMobile: !desktop,
        serviceWorkers: 'block',
        acceptDownloads: false,
        permissions: [],
        env: environment(profile, origin),
        args: [
          '--disable-background-networking',
          '--disable-sync',
          '--disable-extensions',
          '--disable-quic',
          '--disable-component-update',
          '--no-first-run',
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
          '--disable-notifications',
        ],
      });
      const page = context.pages()[0];
      let errors = 0;
      try {
        await context.route('**/*', (r) =>
          new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
        );
        await context.routeWebSocket('**/*', (w) =>
          new URL(w.url()).origin === origin.replace('http:', 'ws:') ? w.connectToServer() : w.close(),
        );
        await context.addCookies(
          cookie.split('; ').map((item) => ({
            name: item.slice(0, item.indexOf('=')),
            value: item.slice(item.indexOf('=') + 1),
            url: origin,
          })),
        );
        page.on('pageerror', () => errors++);
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors++;
        });
        page.setDefaultTimeout(4800);
        phase = 'room load';
        await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        const find = (s) => page.locator(s).first();
        await find(scenario === '--archive' ? '.qc-floor .qc-map' : '.qc-desk:not(.qc-empty)').waitFor();
        const notice = page.getByRole('button', { name: 'Continue', exact: true });
        await notice.waitFor({ timeout: 1400 }).catch(() => {});
        if (await notice.isVisible()) await notice.click();
        const checkTouch = async (selector) => {
          await page.locator(selector).first().click({ trial: true });
          const result = await page.locator(selector).evaluateAll((buttons) =>
            buttons
              .filter((b) => b.offsetWidth > 0)
              .map((b) => {
                const r = b.getBoundingClientRect();
                return [
                  Math.floor(r.left),
                  Math.floor(r.top),
                  Math.floor(r.width),
                  Math.floor(r.height),
                  r.width >= 44 &&
                    r.height >= 44 &&
                    r.left >= 0 &&
                    r.right <= innerWidth &&
                    b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
                ];
              }),
          );
          if (result.some((r) => !r[4])) console.error('control geometry', result);
          assert(
            result.length > 0 && result.every((r) => r[4]),
            'touch controls must be on screen, reachable, and at least 44px',
          );
        };
        const click = async (selector) => find(selector).click();
        const crop = async (name) => {
          if (process.env.QC_STUDIO_EVIDENCE) {
            await page.waitForTimeout(220);
            await page.screenshot({ path: join(process.env.QC_STUDIO_EVIDENCE, name + '.png') });
          }
        };
        if (scenario === '--polish') {
          phase = 'full-height home sidebar';
          const checkSidebar = async (width, height) => {
            await page.setViewportSize({ width, height });
            const settings = page.locator('.qc-home .qc-rail .qc-nav > button:last-child');
            if (width >= 635) await settings.click({ trial: true });
            else await settings.waitFor({ state: 'hidden' });
            const geometry = await page.locator('.qc-home').evaluate((room) => {
              const rail = room.querySelector('.qc-rail');
              const pane = room.closest('[data-conversation-content]').getBoundingClientRect();
              const seat = room.closest('[data-composer-seat]').getBoundingClientRect();
              const sidebar = rail.getBoundingClientRect();
              const brand = rail.querySelector('.qc-wordmark').getBoundingClientRect();
              const opener = document.querySelector('[data-shell-leading]')?.getBoundingClientRect();
              const body = room.querySelector('.qc-workspace').getBoundingClientRect();
              const button = rail.querySelector('.qc-nav > button:last-child').getBoundingClientRect();
              return {
                pane: pane.width, rail: sidebar.width,
                gap: Math.round(pane.bottom - sidebar.bottom), top: Math.round(sidebar.top - pane.top),
                seam: Math.round(body.left - sidebar.right), composer: Math.round(seat.left - sidebar.right),
                footer: Math.round(sidebar.bottom - button.bottom),
                clear: !opener || opener.right <= brand.left || opener.bottom <= brand.top,
              };
            });
            if (geometry.pane < 635) {
              assert.equal(geometry.rail, 0);
              return;
            }
            const details = JSON.stringify(geometry);
            assert(geometry.rail > 0 && Math.abs(geometry.gap) <= 1 && Math.abs(geometry.top) <= 1, details);
            assert(Math.abs(geometry.seam) <= 1 && Math.abs(geometry.composer) <= 1, details);
            assert(geometry.clear && geometry.footer >= 0 && geometry.footer <= 20, details);
          };
          await checkSidebar(1280, 665);
          await crop('sidebar');
          const draft = find('[data-composer-input]');
          await draft.fill('One\nTwo\nThree\nFour\nFive');
          await checkSidebar(768, 570);
          await checkSidebar(635, 480);
          await crop('sidebar-narrow');
          await checkSidebar(634, 480);
          await checkSidebar(390, 844);
          await draft.fill('');
          await checkSidebar(1280, 800);
          phase = 'switch and tooltip';
          const pill = await find('.qc-switch').boundingBox();
          const bar = await find('.qc-room-head').boundingBox();
          assert(pill.x >= bar.x && pill.width < bar.width / 2 && pill.y + pill.height <= bar.y + bar.height);
          const desk = find('.qc-desk:not(.qc-empty)');
          await desk.hover();
          const tip = find('.qc-desk-tip');
          await tip.waitFor();
          assert.equal(await desk.getAttribute('title'), null);
          assert.equal(await desk.getAttribute('aria-describedby'), await tip.getAttribute('id'));
          assert((await tip.locator('strong').innerText()).length > 0);
          assert.equal(await tip.locator('span').innerText(), 'Flash');
          assert.equal(await tip.locator('small').innerText(), 'Completed');
          assert.equal(await tip.evaluate((el) => {
            const r = el.getBoundingClientRect(), b = el.parentElement.getBoundingClientRect();
            return r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom
              && getComputedStyle(el).pointerEvents === 'none';
          }), true);
          assert.equal(await desk.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
          await crop('desk');
          await page.keyboard.press('Escape');
          await tip.waitFor({ state: 'hidden' });
          await find('.qc-switch').hover();
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.keyboard.press('Tab');
          await desk.focus();
          await tip.waitFor();
          assert(await desk.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'solid'));
          assert.equal(await tip.evaluate((el) => getComputedStyle(el).animationName), 'none');
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          phase = 'type and complete folders';
          for (const name of ['Cobalt', 'Copper', 'Coral', 'Quartz', 'Shore', 'Studio', 'Terrace', 'Willow'])
            mkdirSync(join(fixtureHome, name));
          await click('.qc-rail .qc-add');
          await find('input[name=folder]').fill('Paper Kite');
          const path = find('.qc-path input'), submit = find('.qc-project-form button[type=submit]');
          await page.waitForFunction(() => document.querySelector('.qc-name bdi')?.textContent.endsWith('Paper Kite'));
          const pathBox = await find('.qc-path').boundingBox();
          const row = await find('.qc-folders button').boundingBox();
          assert(pathBox.height >= 36 && pathBox.height <= 40 && row.height >= 34 && row.height <= 38);
          const pills = await page.locator('.qc-path-tools button').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
          assert.equal(pills.length, 3);
          assert(pills.every((r, i) => r.height >= 28 && r.height <= 32 && r.top >= pathBox.y + pathBox.height + 4 &&
            r.bottom < row.y && (i === 0 ? r.left > pathBox.x : r.left > pills[i - 1].right)));
          await crop('new-project');
          await path.fill(join(fixtureHome, 'Qu'));
          await path.fill(join(fixtureHome, 'Co'));
          assert(await submit.isDisabled());
          await page.waitForFunction(() => document.querySelectorAll('.qc-folders button').length === 3);
          await path.press('ArrowDown');
          await path.press('ArrowDown');
          await path.press('ArrowUp');
          await path.press('Tab');
          await page.waitForFunction((value) => document.querySelector('.qc-path input').value === value
            && !document.querySelector('.qc-project-form button[type=submit]').disabled, join(fixtureHome, 'Cobalt'));
          await click('.qc-path-tools button:has-text("Up")');
          await find('.qc-folders button:has-text("Coral")').waitFor();
          await path.fill(join(fixtureHome, 'workspace') + '/');
          await find('.qc-folders button:has-text("src")').waitFor();
          await path.fill(join(fixtureHome, 'workspace'));
          await find('.qc-folders button:has-text("src")').waitFor();
          await path.press('ArrowDown');
          await path.press('Enter');
          await page.waitForFunction((value) => document.querySelector('.qc-path input').value === value,
            join(fixtureHome, 'workspace', 'src'));
          await path.fill(join(fixtureHome, 'missing', 'does-not-exist'));
          await find('.qc-results [data-invalid=true]').waitFor();
          assert(await submit.isDisabled());
          await click('.qc-mode button:has-text("Existing folder")');
          await click('.qc-path-tools button:has-text("Home")');
          await find('.qc-folders button:has-text("Willow")').waitFor();
          await find('.qc-project-form button:has-text("Open project"):enabled').waitFor();
          await crop('existing');
          await click('.qc-project-form button:has-text("Cancel")');
          assert(!existsSync(join(fixtureHome, 'Paper Kite')));
          assert.equal(errors, 0);
          return;
        }
        if (scenario === '--panels') {
          const checkTheme = async (selector) => {
            await find(selector).waitFor();
            assert(await find(selector).evaluate((el) => {
              const css = getComputedStyle(el);
              return css.fontFamily.includes('QC Figtree') && css.getPropertyValue('--studio-text').length > 0;
            }));
          };
          phase = 'settings dialog';
          const settings = '[data-shortcut-modal="settings"]';
          await click('.qc-rail .qc-nav button:has-text("Settings")');
          await checkTheme(settings);
          await crop('settings');
          await click(settings + ' nav button:has-text("Agent tools")');
          await find('.qc-tool-settings button').waitFor();
          assert.equal(await page.locator('.qc-tool-settings button').count(), 4);
          await crop('tools');
          phase = 'native shell settings';
          await click('.qc-tool-settings button:has-text("Shell")');
          await find('[data-plugin-panel]').waitFor();
          await find('[data-plugin-item-detail="shell"]').waitFor({ timeout: 14000 });
          await crop('shell');
          await click('.qc-panel-return button');
          await find(settings).waitFor({ state: 'hidden' });
          for (const [label, selector] of [['Plugins', '[data-plugin-panel]'], ['Schedules', '[data-testid=task-manager-page]'], ['Agents', '.oc-board']]) {
            phase = label;
            await click('.qc-rail .qc-nav button:has-text("' + label + '")');
            if (label !== 'Agents') await checkTheme(selector);
            const back = find('.qc-panel-return button');
            const box = await find(selector).boundingBox(), pos = await back.boundingBox();
            assert(box.y >= pos.y + pos.height);
            await crop(label);
            await back.click();
            await find('.qc-room').waitFor();
          }
          phase = 'MCP setup';
          await click('.qc-rail button[aria-label="MCP connectors"]');
          const bundle = find('[data-plugin-detail="@deepseek-ai/dsh-client-ui-connectors"]');
          const add = find('[data-plugin-panel] button[aria-label="Add MCP server"]');
          await bundle.or(add).first().waitFor();
          if (await add.isVisible()) {
            await add.click();
            await page.getByRole('menuitem', { name: 'Add MCP server' }).click();
            await find('[role=dialog] [data-custom-server-page]').waitFor();
            await crop('mcp-form');
            await page.keyboard.press('Escape');
          } else {
            await crop('mcp-setup');
          }
          await click('.qc-panel-return button');
          phase = 'narrow navigation';
          await page.setViewportSize({ width: 390, height: 844 });
          await click('button[aria-label="Room settings"]');
          await click('.qc-settings button[aria-label*="theme"]');
          await click('button[aria-label="Room settings"]');
          await click('.qc-settings .qc-nav button:has-text("Settings")');
          await checkTheme(settings);
          await crop('settings-phone');
          await page.keyboard.press('Escape');
          await click('button[aria-label="Room settings"]');
          await click('.qc-settings .qc-nav button:has-text("Plugins")');
          await checkTheme('[data-plugin-panel]');
          assert.equal(await page.locator('body[data-ds-dark-theme]').count(), 1);
          await crop('plugins-phone');
          await click('.qc-panel-return button');
          await find('.qc-room').waitFor();
          assert.equal(errors, 0);
          return;
        }
        if (scenario === '--projects') {
          phase = 'remote project picker';
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(150);
          await checkTouch('.qc-room-head button, header button');
          assert.equal(await page.evaluate(() => window.__DSH_DIRECTORY_PICKER_BACKEND__?.kind), 'browse');
          await find('.qc-room-head .qc-add').click();
          const field = find('input[name=folder]'),
            commit = find('.qc-project-form button[type=submit]');
          await field.fill('../outside');
          assert(await commit.isDisabled());
          if (process.env.QC_STUDIO_EVIDENCE) await page.screenshot({ path: join(process.env.QC_STUDIO_EVIDENCE, 'mobile.png') });
          await field.fill('Paper Kite');
          await find('.qc-styles label:nth-child(3)').click();
          await page.waitForFunction(
            () => document.querySelector('.qc-project-form button[type=submit]')?.disabled === false,
          );
          assert.equal(absolute(await find('.qc-path input').inputValue()), absolute(fixtureHome));
          await checkTouch('.qc-path-tools button');
          assert(await find('.qc-project-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth));
          assert(await find('.qc-path input').evaluate((el) => el.getBoundingClientRect().height >= 44));
          assert.equal(await find('.qc-style-preview').getAttribute('data-scene'), '2');
          assert(!existsSync(join(fixtureHome, 'Paper Kite')));
          phase = 'create and adopt';
          await commit.click();
          await find('.qc-home .qc-switch:has-text("Paper Kite")').waitFor();
          assert(existsSync(join(fixtureHome, 'Paper Kite')));
          assert.equal(await page.locator('.qc-desk:not(.qc-empty)').count(), 0);
          await find('[data-composer-input]').fill('Private project draft');
          phase = 'project switch and return';
          for (const title of ['workspace', 'Paper Kite']) {
            await find('.qc-switch').click();
            await find('.qc-modal input[type=search]').fill(title);
            await find('.qc-modal .qc-projects button').click();
            await find('.qc-home .qc-switch:has-text("' + title + '")').waitFor();
            if (title === 'workspace')
              assert(!(await find('[data-composer-input]').textContent()).includes('Private project draft'));
          }
          await page.waitForFunction(() =>
            document.querySelector('[data-composer-input]')?.textContent?.includes('Private project draft'),
          );
          await find('button[aria-label="Room settings"]').click();
          await checkTouch('.qc-settings .qc-nav button');
          await find('.qc-settings button:has-text("Room style")').click();
          phase = 'style restored';
          await find('.qc-style-choices button[aria-pressed=true]:has-text("Clay")').waitFor();
          assert.equal(errors, 0);
          return;
        }
        const layout = async () => {
          const width = await find('.qc-stage').evaluate((el) => el.clientWidth);
          const capacity = floorCapacity(width);
          return { width, capacity, floors: Math.ceil(population / capacity) };
        };
        if (scenario === '--archive') {
          const map = find('.qc-floor .qc-map');
          for (const width of [1280, 390, 320]) {
            phase = 'archive at ' + width;
            await page.setViewportSize({ width, height: width === 320 ? 720 : 800 });
            const { capacity, floors } = await layout();
            await find('.qc-map[aria-label="Zoom into ' + floors + ' floors"]').waitFor();
            await map.click();
            const grid = find('.qc-grid');
            await grid.waitFor();
            assert(await grid.evaluate((el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1));
            await grid.evaluate((el) => (el.parentElement.scrollTop = el.scrollHeight));
            const last = '.qc-grid [aria-label="Floor ' + floors + '"] button';
            await find(last).waitFor();
            assert.equal(await page.locator(last).count(), population - (floors - 1) * capacity);
            assert.equal(await page.locator('.qc-grid [aria-label="Floor ' + (floors - 1) + '"] button').count(), capacity);
            await checkTouch(last);
            if (width !== 320) {
              await find('.qc-zoom').click();
              await map.waitFor();
            } else {
              await page.locator(last).last().click();
              await find('.qc-companion').waitFor();
              assert.equal(await find('.qc-companion').getAttribute('data-seat'), '51');
              await find('.qc-companion').click();
              await map.waitFor();
            }
          }
          assert.equal(errors, 0);
          return;
        }
        if (scenario === '--room' || scenario === '--large') {
          phase = 'first conversation';
          await find('.qc-home .qc-desk').click();
          await find('.qc-companion').click();
          for (let n = 2 + seedChats; n <= population; n++) {
            phase = 'conversation ' + n;
            await find('.qc-new').click();
            await find('.qc-home').waitFor();
            await find('[data-composer-input]').fill('Check module ' + n);
            await find('[aria-label="Send message"]').click();
            await find('.qc-focus [data-pose="2"]').waitFor();
            const seat = await find('.qc-companion').getAttribute('data-seat');
            await find('.qc-companion').click();
            await page.waitForFunction(
              (n) =>
                document.querySelector('.qc-panel .qc-room-actions button span')?.textContent === String(n),
              n,
            );
            if (n <= 12) {
              const desk = page.locator('.qc-panel .qc-desk').nth(n - 1);
              await desk.waitFor();
              assert.equal(await desk.getAttribute('data-seat'), seat);
              const { capacity } = await layout();
              assert.equal(await desk.getAttribute('data-floor'), String(Math.ceil(n / capacity)));
              assert.equal(await page.locator('.qc-panel .qc-level').count(), n <= capacity ? 0 : Math.ceil(n / capacity));
            }
          }
          phase = 'agent search tracks the live room width';
          await page.setViewportSize({ width: 390, height: 844 });
          await find('.qc-panel .qc-desk[data-floor="' + Math.ceil(population / 5) + '"]').waitFor();
          if (process.env.QC_STUDIO_EVIDENCE) await page.screenshot({ path: join(process.env.QC_STUDIO_EVIDENCE, 'robots.png') });
          await find('.qc-room-actions button').click();
          const headings = page.locator('.qc-chats h2');
          const { floors } = await layout();
          assert.deepEqual(await headings.allTextContents(), Array.from({ length: floors }, (_, i) => 'Floor ' + (i + 1)));
          await find('.qc-modal input[type=search]').fill('Check module ' + population);
          await page.waitForFunction(() => document.querySelectorAll('.qc-chats button').length === 1);
          assert.deepEqual(await headings.allTextContents(), ['Floor ' + floors]);
          await page.setViewportSize({ width: 320, height: 720 });
          await page.waitForFunction(
            (n) => document.querySelector('.qc-chats h2')?.textContent === 'Floor ' + Math.ceil(n / 4),
            population, { timeout: 3000 },
          );
          assert.equal(await page.locator('.qc-chats button').count(), 1);
          await find('.qc-modal button[aria-label="Close"]').click();
          const measured = [];
          for (const width of [1280, 768, 390, 320]) {
            phase = 'all ' + population + ' desks at ' + width;
            await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
            await page.waitForTimeout(180);
            const { width: available, capacity, floors } = await layout();
            assert.equal(await page.locator('.qc-level').count(), floors > 1 ? floors : 0);
            const drawing = await find('.qc-illustration').boundingBox();
            measured.push({ width, available, capacity, floors, drawing: Math.round(drawing.width) });
            const overview = await find('.qc-illustration .qc-map').isVisible();
            if (!overview) {
              assert.equal(await page.locator('.qc-panel .qc-desk').count(), population);
              const slots = await page.locator('.qc-panel .qc-desk').evaluateAll((els) =>
                els.map((el) => [el.dataset.seat, el.dataset.floor]),
              );
              for (let i = 0; i < slots.length; i++) {
                assert.equal(slots[i][0], String([2, 0, 1][i] ?? i));
                assert.equal(slots[i][1], String(Math.floor(i / capacity) + 1));
              }
              await checkTouch('.qc-panel .qc-desk');
            } else assert.equal(population, 24);
          }
          console.log('Responsive rooms', JSON.stringify(measured));
          assert.deepEqual(measured.map((m) => m.capacity), [12, 7, 5, 4]);
          assert(measured[0].drawing > measured[2].drawing * 2);
          phase = 'zoom, fit and open';
          await find('.qc-zoom').click();
          assert.equal(await page.locator('.qc-panel .qc-desk').count(), population);
          if (population === 24) {
            assert(await find('.qc-panel .qc-floor').evaluate((el) =>
              el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1));
            phase = 'reflow a zoomed room around the focused desk';
            const last = page.locator('.qc-panel .qc-desk').last();
            await last.focus();
            for (const width of [390, 320]) {
              await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
              await page.waitForFunction((floor) => {
                const desk = document.querySelector('.qc-desk:focus');
                const view = desk?.closest('.qc-floor').getBoundingClientRect();
                const box = desk?.getBoundingClientRect();
                return desk?.dataset.floor === floor && box.top >= view.top && box.bottom <= view.bottom;
              }, width === 320 ? '6' : '5', { timeout: 3000 });
              assert.equal(await last.getAttribute('data-seat'), '23');
            }
            phase = 'fit and open after reflow';
          }
          await find('.qc-zoom[aria-pressed=true]').click();
          if (await find('.qc-illustration .qc-map').isVisible())
            await find('.qc-illustration .qc-map').click();
          await page.locator('.qc-panel .qc-desk').last().click();
          await find('.qc-companion').waitFor();
          assert.equal(await find('.qc-companion').getAttribute('data-seat'), String(population - 1));
          assert.equal(errors, 0);
          return;
        }
        const validateChat = async () => {
          await find('.qc-companion').waitFor();
          assert.equal(await page.locator('.qc-room').count(), 0);
          assert(await find('[data-composer-input]').isVisible());
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        };
        const art = () => find('.qc-companion canvas').evaluate((canvas) => canvas.toDataURL());
        phase = 'open';
        await find('.qc-desk').click();
        await validateChat();
        phase = 'animation';
        const one = await art();
        await page.waitForTimeout(350);
        assert(one !== (await art()), 'motion did not start');
        await find('[aria-label="Chat tools"]').click();
        await find('[aria-label="Pause motion"]').click();
        const still = await art();
        await page.waitForTimeout(200);
        assert(still === (await art()), 'paused frame changed');
        await find('[aria-label="Play motion"]').click();
        phase = 'theme';
        const dark = () => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'));
        const previous = await dark();
        await find('.qc-tools [aria-label*="theme"]').click();
        await page.waitForFunction(
          (old) => document.body.hasAttribute('data-ds-dark-theme') !== old,
          previous,
        );
        await find('.qc-tools [aria-label*="theme"]').click();
        await page.waitForFunction(
          (old) => document.body.hasAttribute('data-ds-dark-theme') === old,
          previous,
        );
        phase = 'draft';
        await find('[data-composer-input]').fill('Private studio draft');
        await find('.qc-companion').click();
        await find('.qc-panel .qc-desk').waitFor();
        phase = 'chat list';
        await find('.qc-room-actions button').click();
        await find('.qc-modal input[type=search]').fill('fixture values');
        phase = 'return';
        await find('.qc-chats button').click();
        await validateChat();
        await page.waitForFunction(() =>
          document.querySelector('[data-composer-input]')?.textContent?.includes('Private studio draft'),
        );
        phase = 'running';
        await find('[aria-label="Send message"]').click();
        await find('.qc-focus [data-pose="0"]').waitFor();
        await find('.qc-companion').click();
        await find('.qc-desk[data-status="running"]').waitFor();
        resolve();
        phase = 'completion';
        await find('.qc-desk[data-status="complete"]').waitFor();
        const create = async (title) => {
          await find('.qc-new').click();
          await find('.qc-home').waitFor();
          await find('[data-composer-input]').fill(title);
          await find('[aria-label="Send message"]').click();
        };
        phase = 'ask';
        await create('Review shortcuts');
        await find('.qc-focus [data-pose="1"]').waitFor();
        await find('.qc-companion').click();
        await find('.qc-desk[data-status="question"]').waitFor();
        phase = 'failure';
        await create('Check the layout');
        await find('.qc-focus [data-pose="3"]').waitFor();
        await find('.qc-companion').click();
        await find('.qc-desk[data-status="failed"]').waitFor();
        assert.equal(await page.locator('.qc-desk').count(), 3);
        await find('.qc-desk[data-status="question"]').click();
        await find('.qc-focus [data-pose="1"]').waitFor();
        phase = 'mobile';
        await page.setViewportSize({ width: 320, height: 720 });
        await find('[aria-label="Chat tools"]').waitFor();
        await find('[aria-label="Chat tools"]').click();
        await find('[aria-label="Workspace files"]').waitFor();
        await checkTouch('header button');
        const options = await page
          .locator('[data-option-row]')
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().y));
        assert.equal(options.length, 2);
        assert.equal(options[0], options[1]);
        await find('[aria-label="Chat tools"]').click();
        await page.setViewportSize({ width: 390, height: 844 });
        await find('.qc-companion').click();
        await find('.qc-desk[data-status="failed"]').click();
        await find('.qc-focus [data-pose="3"]').waitFor();
        await validateChat();
        assert.equal(errors, 0);
        phase = 'offline request count';
      } finally {
        resolve();
        await context.close();
      }
    };
    const question = [
      'ask_user_question',
      {
        questions: [
          {
            id: 'keys',
            question: 'Which shortcut should open the menu?',
            options: [{ label: 'Enter' }, { label: 'Tab' }],
          },
        ],
      },
    ];
    if (scenario === '--projects' || desktop || population) {
      const n = population ? population - 1 : 0;
      await withReviewWeb(
        { checkClient, browse: true, seedChats, extraSteps: Array.from({ length: n }, () => []) },
        async ({ requests }) => assert.equal(requests.length, steps.length + n),
      );
      console.log(
        scenario === '--polish' ? 'Studio passed · desktop folders and desk tooltip'
        : scenario === '--panels' ? 'Studio passed · native navigation, MCP setup and phone return'
        : n ? 'Studio passed · ' + population + ' desks together, compact touch targets and zoom'
          : 'Studio passed · project creation, style, switching, isolated drafts, no extra requests',
      );
      return;
    }
    await withReviewWeb(
      {
        checkClient,
        extraSteps: [[], [question], []],
        beforeReply: (index) => {
          if (index === steps.length) return promise;
          if (index === steps.length + 2) throw Error('Synthetic provider failure');
        },
      },
      async ({ requests }) => assert.equal(requests.length, steps.length + 3),
    );
    console.log('Studio passed · 3 sessions, 4 poses, theme, pause, search, drafts and mobile return');
  } catch (e) {
    console.error('Studio failed during', phase, e.name, e.stack?.match(/studio-web\.js:(\d+)/)?.[1]);
    process.exitCode = 1;
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

async function verify() {
  assert.equal(process.env.DSH_PRO_OFFLINE, '1', 'Requires DSH_PRO_OFFLINE=1');
  if (process.platform !== 'win32') return smoke();
  // Reuse the private desktop and kill-on-close job with a fixed test entry.
  // Nothing is installed into the runtime or written to a real browser profile.
  const dir = scratch(),
    { python } = demoPrograms();
  try {
    const launcher = join(dir, 'demo-desktop.py');
    copyFileSync(new URL('../src/demo-desktop.py', import.meta.url), launcher);
    writeFileSync(join(dir, 'demo-browser.js'), 'import(' + JSON.stringify(import.meta.url) + ')');
    const result = spawnSync(python, ['-I', launcher, process.execPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...process.env, DSH_BENCH_DIR: base, QC_STUDIO_WORKER: '1', QC_STUDIO_CASE: scenario ?? '' },
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Studio client check failed');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await verify();
else if (process.env.QC_STUDIO_WORKER === '1') await smoke();
