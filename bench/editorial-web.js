// Invoked by round2-web.js only, on its guarded, disposable loopback client.
// All edits, checks and messages below use synthetic sessions and a local model.
import assert from 'node:assert/strict';
import manifest from '../package.json' with {type:'json'};

async function rail({find,click}) {
  if (!await find('.qc-rail').isVisible()) {
    await click('.qc-nav-open');
    await find('.qc-rail-drawer[open] .qc-rail').waitFor();
    await find('.qc-rail-drawer[open]').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
  }
}

async function scene(app,phase) {
  const {open,page,expect,post,settled,native,sessionId,find}=app;
  phase('prepare studio project');
  for (const [handle,role] of [['render','Renderer'],['profiler','Performance'],['skeptic','Reviewer']]) {
    await post({action:'add',handle,role,name:handle,model:'deepseek-flash',provider:'deepseek-official',effort:'high'});
  }
  expect({text:'**Frame budget**\n\nStart with a recording of the same project on two devices. Separate time spent on drawing from time spent waiting for data.\n\n'+
    '1. Replay the same input trace.\n2. Compare the longest frames.\n3. Check keyboard navigation with motion paused.\n\n'+
    'Keep the baseline in '+String.fromCharCode(96)+'bench/studio-web.js'+String.fromCharCode(96)+' so we can reproduce the result.'});
  await native('ask',{sessionId,text:'What should we measure before changing the renderer?'});
  const labels=['Frame timing','Paint budget'];
  expect(...labels.map(label=>({text:label+' review complete.'})));
  await native('helpers',{sessionId,labels});
  expect({calls:[['group_chat_post',{message:'I’ll check the animation loop with @render.'}]]},
    {calls:[['ping_agent',{agent:'render',message:'Review the static room layer. I’ll check how the desks update.'}]]});
  const reply={calls:body=>[],text:'I’ll compare the frame timings and check the results with motion paused.'};
  expect(reply,{text:'The room already has a static layer. **Keep it cached** and redraw only the moving robots.\n\n1. Keep the room texture until the theme or layout changes.\n2. Pause animation while the tab is hidden.'});
  await post({action:'post',text:'@Atlas work with @render to plan a smoother Studio.'});
  const snapshot=await settled();
  assert.equal(snapshot.members.length,4);
  assert(snapshot.messages.some(m=>m.kind==='handoff'));
  await open();
  await find('.qc-group-composer textarea').waitFor();
  await find('.qc-dock-live:has-text("2 minions")').waitFor();
  assert.equal(await page.locator('.qc-desk').count(),4);
  assert.equal(await page.locator('.qc-minion:not(.qc-helper-count)').count(),2);
}

async function fit(app) {
  await app.fits();
  const out=await app.page.evaluate(()=>{
    const fail=[];
    const selector='.qc-editorial-head,.qc-group-composer,.qc-group-controls,.qc-group-form,.qc-dock-head,.qc-panel-return,'+
      '[data-composer-seat],[data-composer-input],[data-session-panel],.qc-subview-body,.qc-studio-modes,.qc-group-options,'+
      '.qc-primary-chat,.qc-group,[data-conversation-content],.qc-rail,[data-shortcut-modal=sett'+'ings],.oc-board,[data-plugin-panel],.oc-segments';
    for(const el of document.querySelectorAll(selector)) {
      const box=el.getBoundingClientRect();
      if(!box.width||!box.height)continue;
      if(box.left< -1 || box.right>innerWidth+1 || el.scrollWidth>el.clientWidth+2)
        fail.push([el.className || el.localName,box.left,box.right,el.scrollWidth,el.clientWidth]);
    }
    for(const el of document.querySelectorAll('.qc-group-composer button, [data-composer-seat] button,.qc-editorial-head button')) {
      const box=el.getBoundingClientRect();
      if(!box.width||!box.height||el.closest('dialog,[popover]')||getComputedStyle(el).visibility==='hidden')continue;
      if(box.left< -1||box.right>innerWidth+1||box.bottom>innerHeight+1)
        fail.push([el.getAttribute('aria-label')||el.className,box.left,box.right,box.bottom]);
    }
    if(fail.length){
      for(const el of document.querySelectorAll('html,body,#root,.qc-shell,.qc-direct>*,'+
          '.qc-direct [data-slot],.qc-focus,.qc-focus button,.qc-chat-tools,.qc-direct-actions,.qc-thread-studio,'+
          '[data-session-panel],[data-conversation-content],.qc-direct [class*="_header"],.qc-direct [class*="_body"]')){
        const box=el.getBoundingClientRect(),css=getComputedStyle(el);
        if(box.width)fail.push([el.className||el.localName,Math.round(box.x),Math.round(box.width),el.scrollWidth,el.scrollLeft,css.overflowX,css.position]);
      }
    }
    return fail;
  });
  assert.deepEqual(out,[],'Horizontal overflow or clipped controls '+JSON.stringify(out));
}

function tools(app,phase) {
  const {page,crop,find,click,setDark}=app;
  const {width}=page.viewportSize();
  let dark=false;
  const shot=async name=>{
    const id=name+'-'+width+'-'+(dark?'dark':'light');
    phase(id);
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(160);
    await fit(app);
    if (!dark && (name==='group'||name==='thread')) {
      const metrics=await page.evaluate(selector=>{
        const box=s=>document.querySelector(s)?.getBoundingClientRect();
        const group=box('.qc-group-composer');
        const studio=box('.qc-studio-dock');
        const rail=box('.qc-rail-top');
        const top=box('.qc-editorial-head');
        const card=group??box(selector);
        const feed=document.querySelector('.qc-group-feed');
        const offset=feed ? feed.getBoundingClientRect().left+parseFloat(getComputedStyle(feed).paddingInlineStart)-card.left : null;
        return {
          strip:Math.round(studio.height),composer:[Math.round(card.width),Math.round(card.height)],
          streamOffset:offset===null?null:Math.round(offset),
          barOffset:rail?.width && top?Math.round(rail.top+rail.height/2-top.top-top.height/2):null,
        };
      },app.nativeSelector('.InputBar__card'));
      console.log(id,JSON.stringify(metrics));
      assert(Math.abs(metrics.streamOffset??0)<=4,'stream and composer edges should line up');
      assert(Math.abs(metrics.barOffset??0)<=2,'header and rail should share a centerline');
    }
    await crop(id);
  };
  async function theme(value) {
    await setDark(value);
    dark=value;
    await find('.qc-settings').waitFor({state:'hidden'});
  }
  const openTools=async()=>{
    if (!await find('[data-session-panel-toggle]').isVisible()) await click('.qc-chat-tools button');
  };
  return {theme,shot,width,openTools};
}

export async function runWorkspace(app,phase) {
  const {page,find,click}=app, {theme,shot,width,openTools}=tools(app,phase);
  await scene(app,phase);
  const input=find('.qc-group-composer textarea');
  const expand=()=>click('.qc-dock-tools [title="Expand Studio"]');
  for(const dark of [false,true]) {
    await theme(dark);
    await shot('group');
    phase('expand and inspect private helper');
    await expand();
    const child=find('.qc-minion:not(.qc-helper-count)');
    await child.waitFor();
    if (width===390) {await page.keyboard.press('Tab');await child.focus();}
    else await child.hover();
    await find('.qc-desk-tip:has-text("Minion of @Atlas")').waitFor();
    await shot('studio');
    await page.keyboard.press('Escape');
    if (await find('.qc-dock-tools button:has-text("Back to chat")').isVisible())
      await click('.qc-dock-tools button:has-text("Back to chat")');
    await input.waitFor();
    await rail(app);
    await click('.qc-rail .qc-group-add');
    await find('.qc-group-form input[name=handle]').waitFor();
    await shot('add');
    await page.keyboard.press('Escape');
    await input.fill('@');
    await page.waitForFunction(()=>document.querySelectorAll('.qc-group-options [role=option]').length===5);
    await shot('mentions');
    await input.press('Escape');
    await input.fill('');
  }
  phase('group details and return');
  await click('.qc-details-toggle');
  await find('.gd-panel[data-mode='+(width<1080?'overlay':'docked')+']').waitFor();
  await shot('group-details');
  await click('.gd-panel .td-close');
  await find('.gd-panel').waitFor({state:'hidden'});
  phase('Shift-click inserts an address without sending');
  await find('.qc-desk[data-qc-handle="render"]').click({modifiers:['Shift']});
  await page.waitForFunction(()=>document.querySelector('.qc-group-composer textarea')?.value.startsWith('@render'));
  await input.fill('Unsent message');
  await click('.qc-picker-trigger');
  await click('.qc-studio-modes button:has-text("Hidden")');
  await find('.qc-stage').waitFor({state:'hidden'});
  assert.equal(await input.inputValue(),'Unsent message');
  await click('.qc-picker-trigger');
  await click('.qc-studio-modes button:has-text("Strip")');
  await find('.qc-stage').waitFor();
  await input.fill('');
  phase('private chat and pinning');
  await click('.qc-desk[data-qc-handle="Atlas"]');
  await find('.qc-companion').waitFor();
  await find('[data-composer-input]').waitFor();
  if (!await find('[data-session-panel=docked]').isVisible()) {
    await openTools();
    await click('[data-session-panel-toggle]');
  }
  await find('.td-pin').waitFor();
  if(await find('.td-pin').getAttribute('data-pinned')!=='true') await click('.td-pin');
  const floating=width<1080;
  await find('[data-session-panel='+(floating?'overlay':'docked')+']').waitFor();
  if (!floating) {
    const panel=await find('.qc-thread-track [data-session-panel]').boundingBox();
    const composer=await find('[data-composer-seat]').boundingBox();
    assert(panel && composer && panel.x>=composer.x+composer.width-1,'docked details must have their own track');
  }
  await shot('details');
  if (floating) await page.keyboard.press('Escape');
  await find('[data-composer-input]').click();
  await shot('thread');
  await theme(false);
  if (floating) {
    await openTools();
    await click('[data-session-panel-toggle]');
    await find('[data-session-panel=overlay]').waitFor();
  }
  await shot('details');
  await click('.td-customize');
  await find('.td-menu:popover-open').waitFor();
  await page.keyboard.press('Escape');
  if(floating) await page.keyboard.press('Escape');
  await find('[data-composer-input]').click();
  await shot('thread');
  phase('Studio toggle retains the native editor and its draft');
  await find('[data-composer-input]').fill('Keep my draft');
  await expand();
  await click('.qc-dock-tools button:has-text("Back to chat")');
  await page.waitForFunction(()=>document.querySelector('[data-composer-input]')?.textContent.includes('Keep my draft'));
  await click('.qc-companion');
  await input.waitFor();
  await fit(app);
  console.log('Workspace verified',width,'px · both themes, 4 desks, 2 helpers, pin, draft, keyboard and mentions');
}

export async function runControls(app,phase) {
  const {open,page,native,find,click,add,sessionId,post}=app;
  const {theme,shot}=tools(app,phase);
  const id=await add('Nova','Reviewer');
  await open();
  const input=find('.qc-group-composer textarea');
  await input.fill('@Nova review this.');
  await theme(false);
  const info=()=>Promise.all([sessionId,id].map(sessionId=>native('access',{sessionId})));
  const saved=await info();
  phase('open scoped recipient access');
  await click('.gc-access');
  const choice=page.getByText('Full access',{exact:true}).first();
  await choice.waitFor();
  await shot('access');
  // Opening and cancelling broader access must NOT change either participant.
  await choice.click();
  await page.locator('[role=dialog]:visible,dialog[open]').first().waitFor();
  await page.keyboard.press('Escape');
  await find('.gc-access').waitFor();
  assert.deepEqual(await info(),saved);
  phase('inspect model catalog, meter and slash palette');
  await click('.gc-model');
  await find('.gc-panel:popover-open .gc-models').waitFor();
  await shot('models');
  await page.keyboard.press('Escape');
  await click('.gc-usage');
  await find('.gc-panel:popover-open').waitFor();
  await shot('usage');
  await page.keyboard.press('Escape');
  await input.fill('/');
  await find('.qc-group-options').waitFor();
  await shot('commands');
  await input.press('Escape');
  await input.fill('@all check the rendering');
  await find('.gc-recipient select').selectOption(id);
  assert.match(await find('.gc-model').getAttribute('aria-label'),/@Nova/);
  await fit(app);
  await click('.qc-rail .qc-group-member[data-lead] .sa-trigger');
  await find('.qc-rail-menu:popover-open').waitFor();
  await page.keyboard.press('Escape');
  await click('.qc-group-size');
  await find('.qc-primary-chat[data-chat-focus]').waitFor();
  assert(!await find('.qc-rail').isVisible() && !await find('.qc-stage').isVisible());
  await page.keyboard.press('Escape');
  await find('.qc-rail').waitFor();
  await click('.qc-rail .qc-group-member[data-lead] .qc-group-open');
  await find('.qc-companion').waitFor();
  await click('.qc-companion');
  await input.waitFor();
  assert.equal(await input.inputValue(),'@all check the rendering');
  assert.deepEqual(await info(),saved);
  assert.equal((await post({action:'snapshot'})).messages.length,0);
  console.log('Recipient controls verified · cancelled escalation, no writes, routing, drafts and menus');
}

async function checkUnderline(tab) {
  const metrics=await tab.evaluate(el=>{
    const css=getComputedStyle(el), line=getComputedStyle(el,'::after');
    const box=el.getBoundingClientRect(), label=el.querySelector('[data-text]').getBoundingClientRect();
    return {border:css.borderWidth,shadow:getComputedStyle(el.parentElement).boxShadow,
      inset:Math.min(label.left-box.left,box.right-label.right),center:(label.top+label.bottom-box.top-box.bottom)/2,
      underline:line.borderBottomWidth,bottom:line.bottom};
  });
  assert.equal(metrics.border,'0px');
  assert.equal(metrics.shadow,'none');
  assert(metrics.inset>=8 && Math.abs(metrics.center)<=1,JSON.stringify(metrics));
  assert.equal(metrics.underline,'2px');
  assert.equal(metrics.bottom,'0px');
}

// Present choices on the isolated host without staging or submitting anything.
async function checkRestartDialogs(page,settings,build,version) {
  const path='**/orbit/remote';
  let submitted=false;
  const status={build,appVersion:manifest.version,managed:true,busy:false,updating:false,reason:null,
    available:'1'.repeat(16),availableVersion:manifest.version,rollback:'2'.repeat(16),rollbackVersion:'0.1.0'};
  await page.route(path,route=>{
    if(route.request().method()==='GET') return route.fulfill({json:status});
    submitted=true;
    return route.abort();
  });
  try {
    await settings.getByRole('button',{name:'Refresh server status'}).click();
    for(const [name,target] of [['Update & Restart',`v${manifest.version} (build ${status.available})`],
      ['Roll back & Restart',`v0.1.0 (build ${status.rollback})`]]) {
      await settings.getByRole('button',{name,exact:true}).click();
      const dialog=settings.locator('.oc-release dialog[open]');
      await dialog.waitFor();
      assert.deepEqual(await dialog.locator('code').allTextContents(),[version,target]);
      assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
      await dialog.getByRole('button',{name:'Cancel'}).click();
    }
    assert(!submitted);
  } finally { await page.unroute(path); }
}

export async function runReleaseViews(app,phase) {
  const {page,find,click,open,add,touch}=app,{theme,shot,width}=tools(app,phase);
  const svgWarnings=[];
  page.on('console',message=>{
    if(message.type()==='warning' && /stroke-(width|opacity|linecap|linejoin)/i.test(message.text()))
      svgWarnings.push(message.text());
  });
  await add('Nova','Code review');
  await open();
  const build=await page.locator('meta[name="orbit-build"]').getAttribute('content');
  assert.match(build,/^[a-f0-9]{16}$/);
  const version='v'+manifest.version+' (build '+build+')';
  for(const dark of [false,true]) {
    await theme(dark);
    phase('footer layout');
    await rail(app);
    const footer=find('.qc-rail-foot .qc-nav');
    await footer.waitFor();
    const rows=await footer.evaluate(el=>[...el.children].map(row=>{
      const box=row.getBoundingClientRect(),icon=row.querySelector('svg').getBoundingClientRect();
      return {x:icon.x,w:icon.width,y:box.top,bottom:box.bottom,height:box.height,width:box.width};
    }));
    assert.equal(rows.length,4);
    assert(rows.every((r,i)=>r.w===15 && r.x===rows[0].x && r.width===rows[0].width &&
      (!i||r.y>=rows[i-1].bottom) && (width===390?r.height>=44:r.height>=28 && r.height<=30)),JSON.stringify(rows));
    const mcp=footer.getByRole('button',{name:'MCP connectors'});
    assert(await mcp.evaluate(el=>{
      const badge=el.querySelector('span'),box=badge.getBoundingClientRect(),row=el.parentElement.getBoundingClientRect();
      return getComputedStyle(badge).borderWidth==='1px' && row.right-box.right<=8 && box.left>el.previousElementSibling.getBoundingClientRect().right;
    }));
    if(width===390) await touch('.qc-rail-foot button');
    const mark=await find('.qc-rail .qc-wordmark').evaluate(el=>{
      const css=getComputedStyle(el,'::before');
      const encoded=css.backgroundImage.match(/svg\+xml;base64,([\w+/=]+)/)?.[1];
      return encoded && css.display!=='none' ? atob(encoded) : '';
    });
    assert(mark.includes('fill="#faf6ec"') && mark.includes('stroke="#e09a24"'));
    await shot('footer');
    if(width!==390) {
      phase('native sidebar mark');
      await page.keyboard.press('Control+Alt+b');
      await find('[data-sidebar-toggle]').waitFor();
      const logo=find('svg[viewBox="0 0 30 30"]:visible:has(path[stroke="#e09a24"])');
      await logo.waitFor();
      assert.equal(await logo.locator('path[stroke-linecap=round]').count(),1);
      assert.equal(await logo.locator('path[stroke-linejoin=round]').count(),1);
      await shot('history');
      await page.keyboard.press('Control+Alt+b');
      await footer.waitFor();
    }
    await click('.qc-rail .qc-nav button:has-text("Settings")');
    phase('Settings version');
    const settings=page.locator('[data-shortcut-modal=settings]');
    await settings.locator('.oc-release [role=status]').getByText(/This server is unmanaged/).waitFor();
    const label=settings.getByText('QomposerChat '+version);
    await label.scrollIntoViewIfNeeded();
    await shot('version');
    phase('update and rollback confirmation');
    await checkRestartDialogs(page,settings,build,version);
    await page.keyboard.press('Escape');
    await rail(app);
    await click('.qc-rail .qc-nav button:has-text("Plugins")');
    phase('Plugins inventory');
    await find('[data-plugin-toolbar] button[aria-label="Refresh"]:enabled').waitFor({timeout:14000});
    const list=find('[data-plugin-header-part=tabs] [role=tab][aria-selected=true]');
    await list.waitFor();
    await checkUnderline(list);
    const expand=find('[data-mine-group=experimental] > button[aria-expanded=false]');
    if(await expand.isVisible()) await expand.click();
    // This bundled extension has a local markdown overview. No installation or activation.
    await click('[data-plugin-package="@deepseek-ai/dsh-experimental-inspector-profile"] > button');
    phase('Overview tab keyboard and pointer states');
    const tabs=page.locator('[data-plugin-detail] [role=tablist]');
    const overview=tabs.getByRole('tab',{name:'Overview',exact:true});
    await overview.waitFor();
    if(width!==390) {
      const color=()=>overview.evaluate(el=>getComputedStyle(el).backgroundColor);
      const rest=await color();
      await overview.hover();
      assert.notEqual(await color(),rest);
    }
    await overview.click();
    await checkUnderline(overview);
    if(width!==390) await find('[data-plugin-bar]').hover();
    await shot('overview');
    await overview.press('ArrowLeft');
    const selected=tabs.locator('[aria-selected=true]');
    await checkUnderline(selected);
    assert(await selected.evaluate(el=>el.matches(':focus-visible') && getComputedStyle(el).outlineStyle!=='none'));
    await selected.press('ArrowRight');
    assert.equal(await overview.getAttribute('aria-selected'),'true');
    await click('.qc-panel-return button:has-text("Group Chat")');
    await find('.qc-primary-chat .qc-group-composer').waitFor();
  }
  assert.deepEqual(svgWarnings,[]);
  console.log('Verified release UI',width,'px · both themes, brand mark, stacked utilities, version, plugin tabs');
}

export async function runPanels(app,phase) {
  const {page,find,click,open,add}=app,{theme,shot,width}=tools(app,phase);
  await add('Nova','Code review');
  await open();
  for (const dark of [false,true]) {
    await theme(dark);
    await page.keyboard.press('Control+k');
    await find('.oc-palette[open]').waitFor();
    await shot('switch');
    await page.keyboard.press('Escape');
    await rail(app);
    await click('.qc-rail .qc-add');
    const path=find('.qc-project-form .qc-path input');
    await path.waitFor();
    await page.waitForFunction(()=>!!document.querySelector('.qc-path input')?.value);
    await path.fill((await path.inputValue()).replace(/[\\/]+$/,'')+'/'+ 'workspace');
    await find('.qc-project-form input[name=folder]').fill('Field Notes');
    await find('.qc-project-form button[type=submit]:enabled').waitFor();
    await shot('project');
    await page.keyboard.press('Escape');
    for (const [name,label,selector] of [
      ['settings','Settings','[data-shortcut-modal=settings]'],['plugins','Plugins','[data-plugin-panel]'],
      ['agents','Agents Board','.oc-board'],['schedules','Schedules','[data-testid=task-manager-page]'],
    ]) {
      phase('navigate to '+name);
      await rail(app);
      await click('.qc-rail .qc-nav button:has-text("'+label+'")');
      await find(selector).waitFor();
      if(name==='plugins') await find('[data-plugin-toolbar] button[aria-label="Refresh"]:enabled').waitFor({timeout:14000});
      if(name==='settings') {
        // Use the native theme controls without selecting a different preference.
        const options=page.locator('[data-shortcut-modal=settings] button[aria-pressed]').filter({hasText:/^(Light|Dark|System)$/});
        await options.first().waitFor();
        const rects=await options.evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
        assert.equal(rects.length,3);
        assert(rects.every((r,i)=>Math.abs(r.y-rects[0].y)<1 && r.height>=(width===390?44:24) &&
          (!i || r.x>rects[i-1].right)),'Theme choices must share a row without overlapping');
      }
      await shot(name);
      if(name==='settings') await page.keyboard.press('Escape');
      else await click('.qc-panel-return button:has-text("Group Chat")');
      await find('.qc-primary-chat .qc-group-composer').waitFor({timeout:7800}).catch(async e=>{
        const meta=await page.evaluate(()=>[document.querySelector('.qc-shell')?.className,
          document.querySelector('.qc-head-error,.qc-group-notice,.qc-welcome-state')?.textContent,
          document.querySelector('.qc-switch')?.getAttribute('aria-label'),
          document.querySelector('.qc-subview-body')?.firstElementChild?.className,
          document.querySelector('dialog[open]')?.className]);
        throw Error('Return from '+name+': '+JSON.stringify(meta)+' '+e.message);
      });
    }
  }
  console.log('Secondary surfaces verified',width,'px · both themes, Quick Switch, project dialog, settings, plugins, board and schedules');
}
