import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { withGroupWeb } from './group-web.js';
import { environment, scratch } from './harness.js';
import { demoPrograms } from '../src/demo-runner.js';
import { runtime } from '../scripts/harness.js';
import { chatStyle } from '../scripts/chat-style.js';
import { runWorkspace, runPanels, runControls, runReleaseViews } from './editorial-web.js';

function nativeSelector(selector) {
  return chatStyle(selector,['conversation','model-selection'].map(pkg=>
    readFileSync(join(runtime,'node_modules/@deepseek-ai/dsh-client-ui-'+pkg+'/lib/client.js'),'utf8')));
}

// One case per run. The private desktop stops its whole process tree after
// 35 seconds, including the web host's start, so each case stays short.
const scenario = process.env.QC_ROUND2_CASE ?? process.argv[2] ?? '--editorial';
const cases = {
  '--editorial': editorial, '--editorial-laptop': editorial, '--editorial-phone': editorial,
  '--controls': app=>runControls(app,label=>{phase=label;}),
  '--views': views, '--views-laptop': views, '--views-phone': views,
  '--release': releaseViews, '--release-phone': releaseViews,
  '--group': group, '--group-phone': groupPhone,
  '--archive': archive, '--archive-phone': archive, '--delete': deleteOpen, '--blank': blank,
  '--chat': chat, '--chat-phone': chatPhone, '--sidebar': sidebar, '--startup': startup,
  '--existing': existing, '--creator': creator, '--lead': lead, '--lead-phone': leadPhone,
  '--links': links,
  '--round3': round3, '--round3-phone': round3,
  '--wide': wide, '--wide-phone': wide,
};
const phone = scenario?.endsWith('-phone');
const evidence = process.env.QC_STUDIO_EVIDENCE;
const reply = 'Synthetic reply.';
let phase = 'web boot';
function editorial(app){return runWorkspace(app,label=>{phase=label;});}
function views(app){return runPanels(app,label=>{phase=label;});}
function releaseViews(app){return runReleaseViews(app,label=>{phase=label;});}

const member = (id) => '.qc-group-member[data-session-id="' + id + '"]';

// Exercise live roster growth and browser resizing on the same mounted dock.
async function wide({ page, find, add, open, sessionId, expect, native, setDark, fits, click }) {
  const labels = ['Timing', 'Layout', 'Paint'];
  await add('Nova', 'Reviewer');
  expect(...labels.map(label => ({ expect: ['Inspect ' + label], text: label + ' complete.' })));
  await native('helpers', { sessionId, labels });
  await open();
  const dock = find('.qc-studio-dock[data-mode=strip]');
  const widths = phone ? [[390, 844], [320, 720]] : [[1920, 1080], [1600, 900], [1024, 768]];
  const small = new Map();
  for (const count of [2, 8]) {
    if (count === 8) {
      phase = 'grow the group';
      for (const handle of ['Sage', 'Delta', 'Lumen', 'Pixel', 'Orbit', 'Flux']) await add(handle, 'Research');
    }
    await find('.qc-dock-live:has-text("' + count + ' desks"):has-text("3 minions")').waitFor();
    for (const [width, height] of widths) {
      phase = count + ' desks at ' + width;
      await page.setViewportSize({ width, height });
      for (const dark of [false, true]) {
        await setDark(dark);
        await find('.qc-settings').waitFor({state:'hidden'});
        await page.evaluate(() => document.fonts.ready);
        await dock.evaluate(el => Promise.all(el.getAnimations({subtree:true})
          .filter(a => Number.isFinite(a.effect.getComputedTiming().endTime)).map(a => a.finished)));
        await fits();
        const layout = await dock.evaluate(el => {
          const box = node => node.getBoundingClientRect();
          const room = box(el.querySelector('.qc-illustration'));
          const stage = box(el.querySelector('.qc-stage'));
          const controls = [...el.querySelectorAll('.qc-dock-live,.qc-dock-tools button,.qc-zoom')].map(box);
          const targets = [...el.querySelectorAll('.qc-desk,.qc-minion')].map(box);
          const touches = (a,b) => a.right>b.left && a.left<b.right && a.bottom>b.top && a.top<b.bottom;
          return {
            width: Math.round(room.width), height: Math.round(room.height), stage: Math.round(stage.width),
            centered: Math.abs(room.left + room.right - stage.left - stage.right) <= 2,
            clipped: [room,...targets].some(r => r.left<stage.left-1 || r.right>stage.right+1 ||
              r.top<stage.top-1 || r.bottom>stage.bottom+1),
            overlap: controls.some((r,i) => [...controls.slice(i+1),room].some(b => touches(r,b))),
          };
        });
        if (!dark) console.log(phase, JSON.stringify(layout));
        assert(layout.centered && !layout.clipped && !layout.overlap, JSON.stringify(layout));
        if (count === 2) {
          assert(layout.width <= 2 * layout.height);
          small.set(width, layout.width);
        } else if (!phone) assert(layout.width > small.get(width) * 1.5);
        if (phone && count === 8) await find('.qc-illustration .qc-map').waitFor();
        else {
          assert.equal(await dock.locator('.qc-desk').count(), count);
          assert.equal(await dock.locator('.qc-minion:not(.qc-helper-count)').count(), 3);
        }
        if (evidence) await dock.screenshot({path: join(evidence,
          'strip-' + count + '-' + width + '-' + (dark ? 'dark' : 'light') + '.png')});
      }
    }
  }
  phase = 'inspect all desks and helpers at zoom';
  await click('.qc-zoom');
  await find('.qc-zoom[aria-pressed=true]').waitFor();
  assert.equal(await dock.locator('.qc-desk').count(), 8);
  assert.equal(await dock.locator('.qc-minion:not(.qc-helper-count)').count(), 3);
}

async function round3({page,find,click,open,sessionId,expect,native,settled,crop,setDark,fits}) {
  const suffix=phone?'-phone':'-desktop';
  await open();
  phase='owner creates three real teammates from the group composer';
  const text='Add three teammates for a performance debate.';
  const team=['Render','Cache','Network'];
  expect({expect:[text],calls:[['group_chat_post',{message:'I’ll bring in three reviewers and ask for a plan.'}]]},
    {calls:[['list_group_models',{}]]},
    ...team.map(handle=>({calls:[['create_group_agent',{handle,role:handle+' review',provider:'deepseek-official',model:'deepseek-flash'}]]})),
    {calls:[['group_chat_post',{message:'Compare your findings and suggest a test.',to:team}]]},
    ...Array.from({length:4},()=>({text:'Ready to compare measurements.'})));
  const input=find('.qc-group-composer textarea');
  await input.fill(text);
  await input.press('Enter');
  await find('.qc-group-message[data-kind=status]').waitFor({timeout:9000});
  const snapshot=await settled();
  assert.deepEqual(snapshot.members.map(m=>m.handle),['Atlas',...team]);
  if (phone) await click('.qc-nav-open');
  for (const row of snapshot.members) await find(member(row.sessionId)).waitFor();
  if (phone) await click('.qc-rail-close');
  await page.waitForFunction(()=>document.querySelectorAll('.qc-desk').length===4);
  assert.equal(snapshot.messages.filter(m=>m.kind==='status' && m.text.includes('joined')).length,3);
  for (const row of snapshot.members) assert(snapshot.messages.some(m=>m.kind==='agent' && m.sessionId===row.sessionId));
  await input.fill('@rend');
  await page.locator('.qc-group-options [role=option]').filter({hasText:'Render'}).waitFor();
  await input.fill('');
  phase='native private helpers, grouped desk and tooltip';
  const labels=['Frame timing','GPU memory','Layout shifts','Paint cost','Scrolling'];
  expect(...labels.map(label=>({expect:['Inspect '+label],text:'Reading complete for '+label+'.'})));
  const children=await native('helpers',{sessionId,labels});
  assert.equal(children.length,5);
  await find('.qc-minion').waitFor();
  const mini=find('.qc-minion:not(.qc-helper-count)');
  await mini.waitFor();
  assert.equal(await page.locator('.qc-desk').count(),4);
  assert.equal(await page.locator('.qc-group-member').count(),4);
  assert.equal(await find(member(sessionId)+' .qc-helpers').innerText(),'+5');
  assert.equal((await settled()).members.length,4);
  await fits();
  await setDark(false);
  await crop('room-light'+suffix);
  await setDark(true);
  await crop('room-dark'+suffix);
  phase='inspect and open a private child';
  await click('.qc-minion.qc-helper-count');
  await find('.qc-chats [data-minion]').waitFor();
  assert.equal(await page.locator('.qc-chats [data-minion]').count(),5);
  await crop('helpers-list'+suffix);
  await click('.qc-modal [aria-label="Close"]');
  if (phone) await click('.qc-dock-tools [title="Expand Studio"]');
  await mini.scrollIntoViewIfNeeded();
  if (phone) { await page.keyboard.press('Tab'); await mini.focus(); }
  else await mini.hover();
  const tooltip=find('.qc-desk-tip');
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(),/Minion of @Atlas/);
  await crop('helpers-tip'+suffix);
  const name=await tooltip.locator('strong').innerText();
  await page.keyboard.press('Escape');
  await tooltip.waitFor({state:'hidden'});
  await mini.click();
  await page.getByText('Reading complete for '+name+'.',{exact:false}).first().waitFor();
  await crop('helper-transcript'+suffix);
}
async function links({ page, find, open, expect, fits, crop }) {
  await open();
  phase = 'group link rendering';
  const site = 'https://desktop.example.test:4173/';
  const address = site + 'build(a)?tab=1&view=full#preview';
  const context = page.context();
  // Intercept the new tab inside this isolated context. No preview server or external network.
  await context.route(site + '**', route => route.fulfill({
    status:200,contentType:'text/plain',body:'Offline preview',
  }));
  expect({ text: 'Here is the preview\n\n**' + site + '**\n\n[Open details](' + address + ')' });
  const input = find('.qc-group-composer textarea');
  await input.fill('Send the preview link');
  await input.press('Enter');
  const message = find('.qc-group-message[data-kind=agent]');
  const plain = message.getByRole('link',{name:site,exact:true});
  await plain.waitFor({timeout:9000});
  assert.equal(await plain.getAttribute('href'),site);
  assert.doesNotMatch(await message.innerText(), /\*\*/);
  const details = message.getByRole('link',{name:'Open details'});
  const room = page.url();
  await input.fill('Draft stays in chat');
  async function check(link,url) {
    const [tab] = await Promise.all([context.waitForEvent('page',{timeout:5000}),link.click()]);
    try {
      await tab.waitForLoadState('domcontentloaded');
      assert.equal(tab.url(),url);
      assert.equal(await tab.locator('body').innerText(),'Offline preview');
      assert(await tab.evaluate(()=>!window.opener && !document.referrer));
    } finally { await tab.close(); }
    assert.equal(page.url(),room);
    assert.equal(await input.inputValue(),'Draft stays in chat');
  }
  phase = 'click preview from desktop';
  await check(plain,site);
  await crop('clickable-links');
  phase = 'click labeled link at phone width';
  await page.setViewportSize({width:390,height:844});
  await fits();
  await check(details,address);
}

async function existing({ page, find, click, open, crop, post, previous, sessionId }) {
  await open();
  phase = 'existing project roster';
  const { members, messages } = await post({ action: 'snapshot' });
  const expected = [[sessionId, 'Backend API'], [previous.used, 'Frontend polish'], [previous.named, 'Release checklist']];
  assert.deepEqual(messages, []);
  assert.equal(members.length, expected.length);
  await find(member(previous.named)).waitFor();
  assert.equal(await page.locator('.qc-desk:not(.qc-empty)').count(), expected.length);
  for (const [id, title] of expected) {
    const button = find(member(id) + ' .qc-group-open');
    const { handle } = members.find(m => m.sessionId === id);
    assert((await button.innerText()).includes(title), 'missing original title for @' + handle);
    assert((await button.innerText()).includes('@' + handle));
  }
  await crop('existing-project');
  phase = 'autocomplete by existing title';
  const input = find('.qc-group-composer textarea');
  const handle = members.find(m => m.sessionId === previous.used).handle;
  await input.fill('@front');
  const option = page.getByRole('option').filter({hasText: 'Frontend polish'});
  await option.waitFor();
  await option.click();
  assert.equal(await input.inputValue(), '@' + handle + ' ');
  await input.fill('');
  phase = 'find a previously named desk by handle';
  await click('.qc-group-agents');
  await find('.qc-modal input[type=search]').fill('@' + handle);
  await find('.qc-modal .sa-row button:has-text("Frontend polish")').waitFor();
  assert.equal(await page.locator('.qc-modal .sa-row').count(), 1);
  await click('.qc-modal [aria-label="Close"]');
  await find('.qc-modal').waitFor({ state: 'hidden' });
  phase = 'existing desks remain reachable on short screens';
  await page.setViewportSize({ width: 844, height: 390 });
  await click('.qc-nav-open');
  await find(member(previous.named) + ' .qc-group-open').click();
  await find('.qc-companion').waitFor();
  await find('[data-composer-input]').waitFor();
  assert.equal((await post({ action: 'snapshot' })).messages.length, 0);
}

async function creator({ page, find, open, crop, post, previous, sessionId }) {
  await open({selectProject:false});
  phase = 'restored Creator desks and group members agree';
  const ids = [sessionId, previous.used];
  for (const id of ids) await find(member(id)).waitFor();
  assert.equal(await page.locator('.qc-desk:not(.qc-empty)').count(), 2);
  assert.equal(await page.locator('.qc-group-member').count(), 2);
  assert.equal(await find('.qc-presence').innerText(), '2 agents');
  assert.equal(await find('.qc-group-agents b').innerText(), '2');
  phase = 'send a plain message to an existing Creator desk';
  const input = find('.qc-group-composer textarea');
  await input.fill('hello');
  await input.press('Enter');
  await find('.qc-group-message[data-kind=agent]').waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.locator('.qc-group-notice').count(), 0);
  const { messages } = await post({ action:'snapshot' });
  assert.deepEqual(messages.map(m => m.text), ['hello', reply]);
  assert(ids.includes(messages[1].sessionId));
  await crop('creator-group-reply');
}

// Keep each case within the private desktop's fixed budget. Creator
// restore is covered separately, so these checks need only one boot.
async function leadSetup({page,find,open,add,post}) {
  phase = 'project lead and preview';
  await add('Nova','Layout');
  await open();
  const picker = page.getByLabel('Lead agent', {exact:true});
  const input = find('.qc-group-composer textarea');
  const preview = find('.qc-group-to b');
  await picker.waitFor();
  const {members} = await post({action:'snapshot'});
  const [atlas,nova] = members;
  assert.deepEqual(members.map(m=>m.handle),['Atlas','Nova']);
  assert.equal(await picker.inputValue(),atlas.sessionId);
  return {atlas,nova,picker,input,preview};
}

async function lead(app) {
  const { find, post, expect, crop, fits } = app;
  const { atlas, input, preview } = await leadSetup(app);
  const text = 'work with @Nova to improve the project further!';
  await input.fill(text);
  assert.equal(await preview.innerText(),'@Atlas');
  phase = 'lead answers before work';
  expect({expect:[text],calls:[['group_chat_post',{message:'I’ll check the project structure and coordinate with @Nova.'}]]},
    {calls:[['group_chat_history',{}]]},{text:'Project review complete.'});
  await input.press('Enter');
  await find('.qc-group-message[data-kind=agent]:has-text("Project review complete.")').waitFor({timeout:9000});
  const {messages} = await post({action:'snapshot'});
  assert.deepEqual(messages.map(m=>m.sessionId),[null,atlas.sessionId,atlas.sessionId]);
  assert.equal(messages[1].replyTo,messages[0].seq);
  assert.match(await find('.qc-group-destination').innerText(),/@Atlas/);
  await input.fill('@Nova please check the layout');
  assert.equal(await preview.innerText(),'@Nova');
  await fits();
  await crop('lead-desktop');
}

async function leadPhone(app) {
  const { page, find, post, expect, crop, fits, setDark, touch } = app;
  const { nova, input, preview, picker } = await leadSetup(app);
  phase = 'direct address and persisted lead change';
  await touch('.qc-group-lead select');
  await input.fill('@Nova please check the layout');
  assert.equal(await preview.innerText(),'@Nova');
  expect({text:'Layout checked.'});
  await input.press('Enter');
  await find('.qc-group-message[data-kind=agent]:has-text("Layout checked.")').waitFor({timeout:9000});
  assert.equal((await post({action:'snapshot'})).messages.at(-1).sessionId,nova.sessionId);
  assert.equal(await preview.innerText(),'@Atlas');
  await picker.selectOption(nova.sessionId);
  await page.waitForFunction(()=>document.querySelector('.qc-group-to b')?.textContent==='@Nova');
  await page.reload({waitUntil:'domcontentloaded'});
  await picker.waitFor();
  assert.equal(await picker.inputValue(),nova.sessionId);
  assert.match(await find('.qc-group-destination').innerText(),/@Nova/);
  await setDark(true);
  for (const width of [320,390]) {
    await page.setViewportSize({width,height:844});
    await input.fill('Please work with @Atlas');
    assert.equal(await preview.innerText(),'@Nova');
    await fits();
    assert(await find('.qc-group-bar').evaluate(el=>el.scrollWidth<=el.clientWidth));
  }
  await crop('lead-phone');
}

async function startup({ page, find, click, open, crop, post, fixtureHome }) {
  async function landing(project) {
    await find('.qc-panel .qc-group-composer textarea').waitFor();
    assert.equal(await find('.qc-switch .qc-title strong').innerText(), project);
    assert.equal(await find('.qc-group').getAttribute('data-open'),'true');
    assert(await find('.qc-stage').isVisible());
    assert(!await find('[data-composer-input]').isVisible());
    assert(!await find('[data-sidebar-toggle]').isVisible());
  }
  await open({ selectProject: false });
  phase = 'group landing before any user interaction';
  await landing('workspace');
  await crop('group-startup');
  phase = 'reload after a private chat';
  await click('.qc-desk:not(.qc-empty)');
  const draft = 'Unsent private note';
  await find('[data-composer-input]').fill(draft);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await landing('workspace');
  assert.equal(await find('.qc-group-composer textarea').inputValue(), '');
  assert(!await find('.qc-group').evaluate((el, value) => el.textContent.includes(value), draft));
  await click('[aria-label="Room settings"]');
  await click('.qc-settings button:has-text("Back to chat")');
  await page.waitForFunction(value => document.querySelector('[data-composer-input]')?.textContent.includes(value), draft);
  await click('.qc-companion');
  await landing('workspace');
  phase = 'reload after selecting a different project and collapsing chat';
  await click('.qc-rail .qc-projects button:has-text("other")');
  await landing('other');
  await click('.qc-dock-tools [title="Expand Studio"]');
  await find('.qc-group-composer').waitFor({ state: 'hidden' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await find('.qc-studio-dock[data-mode=expanded]').waitFor();
  await click('.qc-dock-tools button:has-text("Back to chat")');
  await landing('other');
  phase = 'a newly created project opens its own empty group';
  await click('.qc-rail .qc-add');
  await find('input[name=folder]').fill('Sunflower');
  await find('.qc-project-form button[type=submit]:enabled').waitFor();
  assert.equal(await find('.qc-path input').inputValue(), fixtureHome);
  await click('.qc-project-form button[type=submit]');
  await find('.qc-switch:has-text("Sunflower")').waitFor();
  await landing('Sunflower');
  assert.equal(await page.locator('.qc-group-member').count(), 0);
  const input = find('.qc-group-composer textarea');
  await input.fill('hello');
  assert(await find('.qc-group-composer button[type=submit]').isDisabled());
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'hello');
  assert.equal(await page.locator('.qc-group-notice').count(), 0);
  phase = 'explicit new chat stays private';
  await click('[aria-label="Room settings"]');
  await click('.qc-settings button:has-text("New chat")');
  await find('.qc-home').waitFor();
  await find('[data-composer-input]').waitFor();
  assert(!await find('.qc-group-composer').isVisible());
  assert.equal((await post({ action: 'snapshot' })).messages.length, 0);
}

async function sidebar({ page, find, click, open, crop }) {
  const history = find('[data-sidebar-toggle]');
  const rail = find('.qc-rail');
  async function projectsOnly() {
    await rail.waitFor();
    const bounds = await rail.boundingBox();
    assert(bounds && Math.abs(bounds.x) < 1, 'Projects starts at ' + bounds?.x + 'px instead of the left edge');
    assert(!await history.isVisible(), 'session history and Projects are both visible');
    assert(!await find('[data-side=sidebar]').isVisible(), 'hidden sidebar still has a resize handle');
  }

  await open();
  phase = 'fresh room';
  await projectsOnly();
  phase = 'save expanded history in chat';
  await click('.qc-desk:not(.qc-empty)');
  await click('[aria-label="Chat tools"]');
  await click('.qc-view-tools .qc-sidebar');
  await history.waitFor();
  await click('button:has-text("New Session")');
  await find('.qc-direct .qc-home').waitFor();
  await projectsOnly();

  phase = 'reload with expanded chat history saved';
  await page.reload({ waitUntil: 'domcontentloaded' });
  await find('.qc-panel .qc-group-composer').waitFor();
  await projectsOnly();
  await crop('studio-project-reload');
  phase = 'explicit history toggle replaces Projects';
  await click('[aria-label="Room settings"]');
  await click('.qc-settings button:has-text("Session history")');
  await history.waitFor();
  assert(!await rail.isVisible());
  await find('.qc-editorial-head .qc-switch').click({ trial: true });
  phase = 'full screen hides history and its resize handle';
  await click('.qc-group-size');
  await find('.qc-primary-chat[data-chat-focus]').waitFor();
  assert(!await history.isVisible() && !await rail.isVisible());
  assert(!await find('[data-side=sidebar]').isVisible());
  await page.keyboard.press('Escape');
  await history.click();
  await projectsOnly();

  phase = 'saved chat sidebar and return to Room';
  await click('.qc-desk:not(.qc-empty)');
  await find('.qc-companion').waitFor();
  await projectsOnly();
  await click('.qc-companion');
  await find('.qc-panel').waitFor();
  await projectsOnly();
  phase = 'keyboard history shortcut in Room';
  await page.keyboard.press('Control+Alt+b');
  await history.waitFor();
  assert(!await rail.isVisible());
  await page.keyboard.press('Control+Alt+b');
  await projectsOnly();
  phase = 'drawer and return to desktop';
  await page.setViewportSize({ width: 390, height: 844 });
  await click('.qc-picker-trigger');
  await click('.qc-focus-option');
  await find('.qc-primary-chat[data-chat-focus]').waitFor();
  await click('[aria-label="Room settings"]');
  await click('.qc-settings button:has-text("Session history")');
  await history.click();
  await history.waitFor({ state: 'hidden' });
  await click('.qc-group-size');
  await page.setViewportSize({ width: 1280, height: 800 });
  await projectsOnly();
}

async function blank({page,find,click,add,open,post}) {
  phase='open named agent before its first turn';
  const id=await add('Quill','Researcher');
  await open();
  await click(member(id)+' .qc-group-open');
  await find('.qc-companion').waitFor();
  await find('[data-composer-input]').fill('An unsent, private draft');
  await click('.qc-companion');
  await find('.qc-panel').waitFor();
  assert.equal((await post({action:'snapshot'})).messages.length,0);
  await click(member(id)+' .qc-group-open');
  await page.waitForFunction(()=>document.querySelector('[data-composer-input]')?.textContent.includes('An unsent, private draft'));
}
const adder = (post) => async (handle, role) => {
  await post({ action: 'add', handle, name: handle, role, model: null, provider: null, effort: null });
  const { members } = await post({ action: 'snapshot' });
  const added = members.find((item) => item.handle === handle);
  assert(added, 'agent was not added');
  return added.sessionId;
};
// Give new agents a real finished turn before the browser opens.
async function talk(post, text, ids) {
  await post({ action: 'post', text });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const { busy, messages } = await post({ action: 'snapshot' });
    if (!busy && ids.every((id) => messages.some((item) => item.sessionId === id && item.text === reply))) return;
    await wait(80);
  }
  assert.fail('agents did not reply');
}

async function fullChat({page, find, click, crop}, phone) {
  phase='room geometry';
  await page.waitForFunction(()=> {
    const stage = document.querySelector('.qc-stage')?.getBoundingClientRect();
    const room = document.querySelector('.qc-illustration')?.getBoundingClientRect();
    return room?.width && room.width <= stage.width + 1 && room.width <= 2.3 * room.height &&
      Math.abs(room.left + room.right - stage.left - stage.right) <= 2;
  });
  const room=await find('.qc-stage').boundingBox(), feed=await find('.qc-group-feed').boundingBox();
  assert(feed.height>room.height,'chat needs more room than the studio');
  assert(await page.locator('.qc-desk:not(.qc-empty)').count()>=3,'desks must remain selectable');
  console.log('Room and message feed heights',Math.round(room.height),Math.round(feed.height));
  phase='full screen with an unsent draft';
  const input=find('.qc-group-composer textarea');
  await input.fill('Keep this draft');
  if (phone) {
    await click('.qc-picker-trigger');
    await click('.qc-focus-option');
  } else await click('.qc-group-size');
  await find('.qc-primary-chat[data-chat-focus]').waitFor();
  assert(!await find('.qc-stage').isVisible());
  const full=await find('.qc-primary-chat').boundingBox();
  const view=page.viewportSize();
  assert(full.height>=view.height-30 && full.width>=view.width-30,JSON.stringify(full));
  await crop(phone?'group-full-dark-phone':'group-full-light');
  if (phone) await click('.qc-group-size');
  else await page.keyboard.press('Escape');
  await find('.qc-stage').waitFor();
  assert.equal(await input.inputValue(),'Keep this draft');
  await input.fill('');
}

async function group({ page, find, click, crop, setDark, post, add, open }) {
  phase = 'named agents';
  const ledger = await add('Ledger', 'Code reviewer'), harbor = await add('Harbor', 'Researcher');
  await open();
  await setDark(false);
  phase = 'roster';
  for (const id of [ledger, harbor]) await find(member(id)).waitFor();
  await crop('group-roster-light');

  phase = 'add agent dialog';
  await click('.qc-group-add');
  const form = find('.qc-group-form'), handle = form.locator('input[name=handle]');
  await handle.waitFor();
  assert(await handle.evaluate((el) => el === document.activeElement), 'the handle should have focus');
  await handle.fill('ledger');
  await form.locator('button[type=submit]').click();
  await form.locator('[role=alert]').waitFor();
  assert.equal(await handle.getAttribute('aria-invalid'), 'true');
  await handle.fill('Canvas');
  assert.equal(await form.locator('input[name=name]').inputValue(), 'Canvas');
  await form.locator('.qc-group-presets button:has-text("Tester")').click();
  assert.equal(await form.locator('input[name=role]').inputValue(), 'Tester');
  const model = form.locator('select[name=model]');
  assert((await model.locator('option').count()) > 1, 'no models to choose');
  await model.selectOption({ index: 1 });
  await crop('group-add-light');
  await form.locator('button[type=submit]').click();
  await form.waitFor({ state: 'hidden' });
  await find('.qc-group-member:has-text("@Canvas")').waitFor();

  phase = 'mention suggestions';
  await find('.qc-group-composer').waitFor();
  const input = find('.qc-group-composer textarea'), options = page.locator('.qc-group-options [role=option]');
  await input.pressSequentially('@');
  await options.first().waitFor();
  assert.match(await options.last().innerText(), /@all/);
  await crop('group-mention-light');
  await input.pressSequentially('led');
  await page.waitForFunction(() => document.querySelectorAll('.qc-group-options [role=option]').length === 1);
  await input.press('Enter');
  assert.equal(await input.inputValue(), '@Ledger ');
  await options.first().waitFor({ state: 'hidden' });

  phase = 'everyone replies';
  await input.fill('@all Share a one-line status.');
  await click('.qc-group-composer button[type=submit]');
  for (const name of ['Ledger', 'Harbor', 'Canvas'])
    await page.locator('.qc-group-message[data-kind=agent]', { hasText: '@' + name })
      .filter({ hasText: reply }).first().waitFor({ timeout: 10000 });
  await find('.qc-group-stop').waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), '');
  const { messages } = await post({ action: 'snapshot' });
  for (const id of [ledger, harbor])
    assert.equal(messages.filter((item) => item.sessionId === id && item.kind === 'agent').length, 1);
  await crop('group-chat-light');
  await fullChat({page,find,click,crop},false);

  phase = 'open a private chat from the roster';
  await click(member(ledger) + ' .qc-group-open');
  await find('.qc-companion').waitFor();
  await find('[data-composer-input]').waitFor();
}

async function groupPhone({ page, find, click, crop, setDark, post, add, open, fits, touch }) {
  phase = 'named agents';
  const ids = [await add('Ledger', 'Code reviewer'), await add('Harbor', 'Researcher')];
  await talk(post, '@all Share a one-line status.', ids);
  await open();
  await setDark(true);
  phase = 'phone roster';
  await click('.qc-nav-open');
  for (const id of ids) await find(member(id)).waitFor();
  await fits();
  await touch('.qc-group-bar button');
  await crop('group-roster-dark-phone');
  await click('.qc-rail-close');
  phase = 'phone group chat';
  await find('.qc-group-composer').waitFor();
  await page.locator('.qc-group-message[data-kind=agent]').nth(1).waitFor();
  await touch('.qc-group-composer button');
  await crop('group-chat-dark-phone');
  await fullChat({page,find,click,crop},true);
  await find('.qc-group-composer textarea').pressSequentially('@');
  await touch('.qc-group-options [role=option]');
  await crop('group-mention-dark-phone');
  phase = 'phone add dialog';
  await click('.qc-nav-open');
  await click('.qc-group-add');
  await find('.qc-group-form').waitFor();
  assert(await find('.qc-modal[open]').evaluate((el) => el.scrollWidth <= el.clientWidth), 'dialog overflows');
  await crop('group-add-dark-phone');
  await page.keyboard.press('Escape');
  await find('.qc-group-form').waitFor({ state: 'hidden' });
  await fits();
}

// A roster scroll closes the menu, so settle the row before pressing it.
async function menu({ page }, trigger, label) {
  await trigger.scrollIntoViewIfNeeded();
  await page.waitForTimeout(180);
  await trigger.click();
  const items = page.locator('.sa-menu:popover-open');
  await items.waitFor();
  if (label) await items.getByRole('button', { name: label, exact: true }).click();
  return items;
}

async function archive(app) {
  const { page, find, click, crop, setDark, post, add, open } = app;
  phase = 'named agents';
  const ledger = await add('Ledger', 'Code reviewer'), harbor = await add('Harbor', 'Researcher');
  await talk(post, '@all Share a one-line status.', [ledger, harbor]);
  await open();
  await setDark(phone);
  phase = 'archive';
  const trigger = (id) => page.locator(member(id) + ' .sa-trigger');
  if (phone) await click('.qc-nav-open');
  await menu(app, trigger(ledger));
  await crop(phone?'session-menu-dark-phone':'session-menu-light');
  await page.locator('.sa-menu:popover-open').getByRole('button', { name: 'Archive', exact: true }).click();
  await click('.qc-group-agents');
  await click('.sa-tabs button:has-text("Archived")');
  // Titles can repeat. The archived details carry the exact chat ID.
  const saved = page.locator('.sa-archive .sa-row', { hasText: ledger });
  await saved.waitFor();
  assert.equal(await page.locator('.sa-archive .sa-row').count(), 1);
  await saved.locator('summary').click();
  await crop(phone?'archived-dark-phone':'archived-light');

  phase = 'cancel deletion in the modal';
  await saved.locator('.sa-danger').click();
  const dialog = page.locator('.sa-dialog[open]');
  await dialog.waitFor();
  assert.equal(await dialog.evaluate(() => document.activeElement.textContent), 'Cancel');
  await crop(phone?'delete-dark-phone':'delete-light');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await saved.waitFor();

  phase = 'restore';
  await saved.locator('button[aria-label^="Restore "]').click();
  await saved.waitFor({ state: 'detached' });
  await click('.qc-modal button[aria-label="Close"]');
  if (phone) await click('.qc-nav-open');
  await trigger(ledger).waitFor();

  phase = 'delete an idle chat';
  await menu(app, trigger(harbor), 'Delete…');
  await dialog.waitFor();
  await dialog.locator('.sa-danger').click();
  await dialog.waitFor({ state: 'hidden', timeout: 9000 });
  await page.locator(member(harbor)).waitFor({ state: 'detached' });
  const { members } = await post({ action: 'snapshot' });
  assert(!members.some((item) => item.sessionId === harbor), 'deleted agent is still in the group');
  assert(members.some((item) => item.sessionId === ledger), 'the restored agent is missing');
  await find(member(ledger)).waitFor();
  await crop(phone?'after-delete-dark-phone':'after-delete-light');
}

async function deleteOpen(app) {
  const { page, find, click, crop, post, add, open } = app;
  phase = 'named agent';
  const id = await add('Harbor', 'Researcher');
  await talk(post, '@Harbor Share a one-line status.', [id]);
  await open();
  phase = 'open the chat';
  const label = await page.locator(member(id) + ' .sa-trigger').getAttribute('aria-label');
  await click(member(id) + ' .qc-group-open');
  await find('.qc-companion').click();
  await find('.qc-panel').waitFor();
  phase = 'find the open chat on the board';
  await click('.qc-rail .qc-nav button:has-text("Agents")');
  await find('.oc-board').waitFor();
  const trigger = page.locator('.oc-board').getByRole('button', { name: label, exact: true });
  assert.equal(await trigger.count(), 1, 'the chat title must be unique here');
  await menu(app, trigger, 'Delete…');
  const dialog = page.locator('.sa-dialog[open]');
  await dialog.waitFor();
  await crop('board-delete');
  phase = 'delete the open chat';
  await dialog.locator('.sa-danger').click();
  await dialog.waitFor({ state: 'hidden', timeout: 9000 });
  await trigger.waitFor({ state: 'detached' });
  await page.locator('.qc-home, .oc-board, .qc-panel').first().waitFor();
  assert(!(await post({ action: 'snapshot' })).members.some((item) => item.sessionId === id));
  await crop('after-open-delete');
  phase = 'reload after deletion';
  await open();
  await find('.qc-group-bar').waitFor();
  assert.equal(await page.locator(member(id)).count(), 0, 'deleted chat returned after a reload');
}

async function picker({ page, click, crop }, name) {
  await click(nativeSelector('.ModelSelect__trigger'));
  await page.locator('.qc-picker').waitFor();
  if (!await page.locator('.qc-picker-models').count()) await click('.qc-picker [role="menuitem"]');
  await page.locator('.qc-picker-models').waitFor();
  assert(await page.locator('.qc-picker-logo svg').count() >= 2,'lab marks missing');
  assert((await page.locator('.qc-picker [data-model-id]').count()) > 0, 'the picker has no models');
  assert(await page.locator('.qc-picker').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  }), 'the picker leaves the screen');
  await crop(name);
  await page.keyboard.press('Escape');
  if (await page.locator('.qc-picker').isVisible()) await page.keyboard.press('Escape');
  await page.locator('.qc-picker').waitFor({ state: 'hidden' });
}

async function chat(app) {
  const { page, find, click, crop, setDark, open, fits } = app;
  await page.setViewportSize({ width: 1440, height: 900 });
  await open();
  await setDark(false);
  phase = 'private chat';
  await click('.qc-desk:not(.qc-empty)');
  await find('.qc-companion').waitFor();
  await find('[data-composer-input]').waitFor();
  phase = 'pinned details';
  const docked = page.locator('[data-session-panel=docked]'), overlay = page.locator('[data-session-panel=overlay]');
  if (!await docked.isVisible()) {
    await click('[data-session-panel-toggle]');
    await overlay.waitFor();
    await click('.td-pin');
  }
  await docked.waitFor();
  assert.equal(await find('.td-pin').getAttribute('data-pinned'), 'true');
  await fits();
  await crop('chat-light');
  phase = 'model picker';
  await picker(app, 'model-light');
  phase = 'customize details';
  await click('.td-customize');
  const choices = page.locator('.td-menu:popover-open');
  await choices.waitFor();
  const box = choices.locator('input[type=checkbox]').first(), all = choices.getByRole('button', { name: 'Show all' });
  assert(await box.isChecked() && await all.isDisabled());
  await box.uncheck();
  await crop('details-menu-light');
  await all.click();
  assert(await box.isChecked());
  await page.keyboard.press('Escape');
  await choices.waitFor({ state: 'hidden' });
  phase = 'unpin and pin';
  await docked.waitFor();
  await click('.td-pin');
  await overlay.waitFor();
  await click('.td-pin');
  await docked.waitFor();
  phase = 'dark chat';
  await setDark(true);
  await crop('chat-dark');
  phase = 'narrow collapse';
  await page.setViewportSize({ width: 700, height: 800 });
  await docked.waitFor({ state: 'detached' });
  await fits();
  await crop('chat-narrow-dark');
  phase = 'pin returns with room';
  await page.setViewportSize({ width: 1440, height: 900 });
  await docked.waitFor();
}

async function chatPhone(app) {
  const { page, find, click, crop, setDark, open, fits, touch } = app;
  await open();
  phase = 'phone chat';
  await click('.qc-desk:not(.qc-empty)');
  await find('.qc-companion').waitFor();
  await find('[data-composer-input]').waitFor();
  await setDark(true);
  await fits();
  await touch(nativeSelector('.InputBar__row button'));
  assert.equal(await page.locator('[data-session-panel=docked]').count(), 0, 'details should not dock on a phone');
  await crop('chat-dark-phone');
  phase = 'phone model picker';
  await picker(app, 'model-dark-phone');
  phase = 'phone details';
  await click('[aria-label="Chat tools"]');
  await crop('chat-tools-dark-phone');
  await click('[data-session-panel-toggle]');
  await find('[data-session-panel=overlay]').waitFor();
  await crop('details-dark-phone');
  await click('.td-customize');
  await find('.td-menu:popover-open').waitFor();
  await crop('details-menu-dark-phone');
  await page.keyboard.press('Escape');
  await click('[data-session-panel-toggle]');
  await page.locator('[data-session-panel=overlay]').waitFor({ state: 'detached' });
  phase = 'phone light';
  await setDark(false);
  await crop('chat-light-phone');
  await page.setViewportSize({ width: 320, height: 720 });
  await fits();
}

async function smoke() {
  const { cache, executablePath } = demoPrograms();
  const profile = scratch(), secrets = [], errors = [];
  const safe = (text) => secrets.reduce((value, secret) => value.replaceAll(secret, '[hidden]'), text)
    .replace(/token=[\w-]+/g, 'token=[hidden]');
  try {
    const checkClient = async ({ origin, cookie, post, fixtureHome, previous, sessionId, expect, native, settled }) => {
      assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      const cookies = cookie.split('; ').map((item) => ({
        name: item.slice(0, item.indexOf('=')), value: item.slice(item.indexOf('=') + 1), url: origin,
      }));
      secrets.push(...cookies.map((item) => item.value).filter(Boolean));
      phase = 'launch';
      const context = await chromium.launchPersistentContext(join(profile, 'p'), {
        executablePath: executablePath || (process.platform === 'win32'
          ? join(cache, 'chromium_headless_shell-1248', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
          : chromium.executablePath()),
        headless: true,
        chromiumSandbox: true,
        timeout: 11000,
        viewport: phone ? { width: 390, height: 844 } : scenario.endsWith('-laptop') ?
          {width:1024,height:768} : ['--editorial','--views','--controls','--release'].includes(scenario) ?
            {width:1440,height:900} : { width: 1280, height: 800 },
        hasTouch: phone,
        isMobile: phone,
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
      try {
        const page = context.pages()[0];
        await context.route('**/*', (r) =>
          new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
        );
        await context.routeWebSocket('**/*', (w) =>
          new URL(w.url()).origin === origin.replace('http:', 'ws:') ? w.connectToServer() : w.close(),
        );
        await context.addCookies(cookies);
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors.push(msg.text());
        });
        page.setDefaultTimeout(4800);
        const find = (selector) => page.locator(selector).first();
        const click = (selector) => find(selector).click();
        const isDark = () => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'));
        await cases[scenario]({
          page, find, click, post, fixtureHome, previous, sessionId, expect, native, settled, add: adder(post), nativeSelector,
          async open({ selectProject = true } = {}) {
            phase = 'room load';
            await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
            await find('.qc-switch:enabled').waitFor({ timeout: 9000 });
            const notice = page.getByRole('button', { name: 'Continue', exact: true });
            await notice.waitFor({ timeout: 1400 }).catch(() => {});
            if (await notice.isVisible()) {
              await notice.click();
              await notice.waitFor({state:'hidden'});
            }
            if (!selectProject) return;
            if (!await find('.qc-switch:has-text("workspace")').isVisible()) {
              await click('.qc-switch');
              await click('.qc-modal .qc-projects button:has-text("workspace")');
            }
            await find('.qc-desk:not(.qc-empty)').waitFor();
          },
          async crop(name) {
            if (!evidence) return;
            await page.waitForTimeout(220);
            if (['chat-light','chat-light-phone','group-roster-light','group-roster-dark-phone','model-light'].includes(name)) {
              const elements={header:nativeSelector('.ConversationRoot__header'),composer:nativeSelector('.InputBar__card'),
                dock:'.qc-group',panel:'[data-session-panel=docked]',picker:'.qc-picker-models'};
              const sizes=await page.evaluate(s=>Object.fromEntries(Object.entries(s).map(([k,v])=>{
                const r=document.querySelector(v)?.getBoundingClientRect();
                return [k,r&&[Math.round(r.width),Math.round(r.height)]];
              })),elements);
              console.log(name,JSON.stringify(sizes));
            }
            await page.screenshot({ path: join(evidence, name + '.png') });
          },
          // The room keeps the theme in its settings. A chat keeps it in tools.
          async setDark(dark) {
            if (await isDark() === dark) return;
            const inChat = await find('.qc-companion').isVisible();
            const tools = page.locator('[aria-label="Chat tools"]');
            if (!inChat) await click('button[aria-label="Room settings"]');
            else if (await tools.getAttribute('aria-expanded') !== 'true') await tools.click();
            await click((inChat ? '.qc-view-tools' : '.qc-settings') + ' button[aria-label*="theme"]');
            await page.waitForFunction((want) => document.body.hasAttribute('data-ds-dark-theme') === want, dark);
            if (inChat && await tools.getAttribute('aria-expanded') === 'true') await tools.click();
          },
          async fits() {
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page scrolls sideways');
          },
          async touch(selector) {
            await find(selector).waitFor();
            const small = await page.locator(selector).evaluateAll((items) => items
              .map((el) => el.getBoundingClientRect())
              .filter((r) => r.width > 0 && (Math.round(r.width) < 44 || Math.round(r.height) < 44))
              .map((r) => [Math.round(r.width), Math.round(r.height)]));
            assert.deepEqual(small, [], 'touch targets under 44px in ' + selector);
          },
        });
        phase = 'page errors';
        assert.deepEqual(errors, []);
        phase = 'shutdown';
      } finally {
        await context.close();
      }
    };
    const design=[editorial,views,releaseViews,wide].includes(cases[scenario]);
    await withGroupWeb({ checkClient, deadlineMs: 31000, remote: scenario === '--startup'||design, editorial:design,
      pluginTabs: cases[scenario]===releaseViews,
      existing: scenario === '--creator' ? 'cordis' : scenario === '--existing',
      autoReply: !design && !['--startup','--existing','--lead','--lead-phone','--links','--round3','--round3-phone'].includes(scenario) });
    console.log('Studio group check passed · ' + scenario.slice(2));
  } catch (error) {
    const lines = [...new Set(error.stack?.match(/(?:editorial|round2)-web\.js:\d+/g))].slice(0, 4).join(' ');
    console.error('Round 2 failed · ' + scenario.slice(2) + ' during ' + phase, lines);
    console.error(safe(String(error.message)).split('\n').slice(0, 6).join('\n'));
    if (errors.length) console.error('Page errors:', safe(errors.slice(0, 4).join('\n')).slice(0, 1200));
    process.exitCode = 1;
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

function verify() {
  assert.equal(process.env.DSH_PRO_OFFLINE, '1', 'Requires DSH_PRO_OFFLINE=1');
  assert(Object.hasOwn(cases, scenario ?? ''), 'Choose one case: ' + Object.keys(cases).join(', '));
  if (evidence) mkdirSync(evidence, { recursive: true });
  if (process.platform !== 'win32') return smoke();
  // Reuse the private desktop and kill-on-close job with a fixed test entry.
  // The worker's files stay under this folder, so a forced stop leaves nothing.
  const dir = scratch(), { python } = demoPrograms();
  try {
    const launcher = join(dir, 'demo-desktop.py');
    copyFileSync(new URL('../src/demo-desktop.py', import.meta.url), launcher);
    writeFileSync(join(dir, 'demo-browser.js'), 'import(' + JSON.stringify(import.meta.url) + ')');
    const result = spawnSync(python, ['-I', launcher, process.execPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...process.env, DSH_BENCH_DIR: join(dir, 'w'), QC_ROUND2_WORKER: '1', QC_ROUND2_CASE: scenario },
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Round 2 client check failed');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

if (process.env.QC_ROUND2_WORKER === '1') await smoke();
else if (import.meta.url === pathToFileURL(process.argv[1]).href) await verify();
