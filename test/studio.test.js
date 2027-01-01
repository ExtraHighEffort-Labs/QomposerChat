import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtime } from '../scripts/harness.js';
import {
  appearance,
  canEnter,
  inventory,
  roomRows,
  projectOf,
  roomStyles,
  startsInRoom,
  validFolder,
  addProject,
  projectStats,
} from '../src/ui/studio-state.js';
import { sessionState } from '../src/ui/sessions.js';
import {
  archivePlan, floorCapacity, floorNumber, floorPlan, seatNumber, roomSize, deskPoint, illustratedLimit, stripBays, studioStrip, minionSpots,
} from '../src/ui/studio-floor.js';
import { animateStudio } from '../src/ui/studio-motion.js';

test('strip windows grow with the team, stop at a full floor and contract with usable width', () => {
  const baysAt = (width, height, count) => stripBays(count, floorCapacity(width), width, height);
  const teams = [0, 1, 2, 3, 4, 6, 8, 12, 16, 24, 48];
  assert.deepEqual(teams.map(n => baysAt(1920, 195, n)), [1, 1, 2, 2, 3, 5, 7, 11, 15, 15, 15]);
  assert.deepEqual(teams.map(n => baysAt(802, 153, n)), [1, 1, 2, 2, 3, 5, 7, 8, 8, 8, 8]);
  assert.deepEqual(teams.map(n => baysAt(390, 153, n)), [1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 3]);
  assert.equal(baysAt(320, 153, 2), 1);
  assert.equal(baysAt(3440, 195, 2), 2);
  assert.equal(studioStrip(2, 16, 22).span, 320);
  assert.equal(studioStrip(48, 16, 22).span, studioStrip(16, 16, 22).span);
});

test('strip bays keep the art, desk targets and helpers inside a single floor', () => {
  for (const [width, height] of [[320,153], [390,153], [768,153], [1048,179], [1378,179], [1698,195], [3440,195]]) {
    const capacity = floorCapacity(width);
    let previous=0;
    for (let count=1; count<=capacity; count++) {
      const bays=stripBays(count,capacity,width,height);
      const plan=studioStrip(count,capacity,bays);
      const size=roomSize(plan,width,height,false,true);
      assert(size.width<=width+0.1);
      assert(size.height<=height+0.1);
      assert(size.width+0.1>=previous, 'a new agent shrank the room');
      previous=size.width;
      assert(width-size.width>=479.9 || height-size.height>=27.9, 'room overlaps the toolbar');
      assert(!size.overview);
      assert.equal(plan.span,160*bays);
      const items=Array.from({length:count},(_,i)=>({minions:i===0?[{},{},{}]:[]}));
      assert.equal(minionSpots(plan,size,items).filter(s=>s.row).length,3);
      const xs=Array.from({length:count},(_,i)=>plan.seats[seatNumber(i)].x).sort((a,b)=>a-b);
      for (let i=1;i<count;i++) assert((xs[i]-xs[i-1])*size.scale>=size.hit);
    }
  }
  const stack=studioStrip(11,5,10);
  assert.equal(stack.bases.length,3);
  assert.equal(stack.seats.length,11);
  assert.equal(studioStrip(49,16,3),null);
});

test('the studio uses session status without treating a completed turn as a passing check', () => {
  for (const kind of ['approval', 'question', 'plan-review']) {
    const status = { running: true, pendingInteraction: { kind }, orbitLast: 'failed' };
    assert.equal(sessionState(true, status), kind);
    assert.equal(appearance(kind).pose, 1);
    assert.equal(appearance(sessionState(false, status)).pose, null);
  }
  const cases = [
    [{ running: true, orbitLast: 'failed' }, 0, 'Active'],
    [{ running: false, completionFailed: true }, 3, 'Failed'],
    [{ orbitLast: 'failed', completionUnread: false }, 3, 'Failed'],
    [{ running: false }, 2, 'Idle'],
    [{ orbitLast: 'complete' }, 2, 'Completed'],
    [{}, null, 'Status unavailable'],
  ];
  for (const [status, pose, label] of cases)
    assert.deepEqual(appearance(sessionState(true, status)), { pose, label });
});

test('rooms scope desks to a workspace, keep seats stable and recheck the exact subagent address', () => {
  const a = { workspaceId: 'a', title: 'Same', sessionIds: ['1', '2', '3', '4', '5'] };
  const b = { workspaceId: 'b', title: 'Same', sessionIds: ['6'] };
  const spaces = { phase: 'ready', items: [a, b], archivedSessionIds: ['3'], pinnedSessionIds: [] };
  const list = {
    phase: 'ready',
    ids: ['1', '2', '3', '4', '5', '6'],
    byId: {},
    projectionsBySession: {
      1: {
        values: {
          subagentCatalog: [
            { id: 'child', mode: 'one-shot' },
            { id: 'external', mode: 'external' },
          ],
        },
      },
    },
  };
  for (const id of list.ids) list.byId[id] = { id, updatedAt: Number(id), title: 'Same' };
  list.byId[2].blank = true;
  list.byId[4].formatStatus = 'migration-required';
  const read = () => inventory(list, spaces, new Map(), true);
  const first = roomRows(read(), a);
  assert.deepEqual(
    first.map((r) => r.id),
    ['5', '4', '1'],
  );
  assert.deepEqual(first[2].minions.map(r=>r.id),['child','external']);
  assert.equal(projectStats(read()).get('a').total,3);
  assert.equal(projectOf('child', first, spaces), a);
  assert.deepEqual(
    roomRows(read(), b).map((r) => r.id),
    ['6'],
  );
  list.byId[1].updatedAt = 100;
  assert.deepEqual(
    roomRows(
      read(),
      a,
      first.map((r) => r.id),
    ),
    first.map((r) => ({ ...r, updated: r.id === '1' ? 100 : r.updated })),
  );
  assert.equal(canEnter(first[1], read()), false);
  assert.equal(canEnter(first[2].minions[1], read()), false);
  const child = first[2].minions[0];
  assert.equal(canEnter(child, read()), true);
  assert.equal(canEnter(child, inventory(list, spaces, new Map(), false)), false);
  assert.equal(inventory(list, { ...spaces, phase: 'pending' }, new Map(), true), null);
  assert.equal(inventory({ ...list, phase: 'pending' }, spaces, new Map(), true), null);
  list.projectionsBySession[1].values.subagentCatalog[0].mode = 'continuable';
  assert.equal(canEnter(child, read()), false);
  b.sessionIds.push('5');
  assert.equal(canEnter(first[0], read()), false);
  spaces.archivedSessionIds.push('1');
  assert.equal(canEnter(child, read()), false);
});

test('nested helpers keep their direct addresses but attach only to a visible same-project desk',()=>{
  const project={workspaceId:'a'};
  const desk={project,id:'desk',address:'desk',handle:'Atlas'};
  const child=(id,parentSessionId)=>({project,id,address:{parentSessionId,childSessionId:id,mode:'continuable'},canOpen:true});
  const nested=child('deep','first');
  const rows=[nested,child('first','desk'),desk,child('cycle','cycle'),child('other','gone'),
    {...child('foreign','desk'),project:{workspaceId:'b'}}];
  const [parent]=roomRows(rows,project,['deep','desk']);
  assert.deepEqual(parent.minions.map(m=>[m.id,m.deskId,m.deskLabel]),
    [['deep','desk','@Atlas'],['first','desk','@Atlas']]);
  assert.equal(canEnter(parent.minions[0],rows),true);
  assert.equal(canEnter(parent.minions[0],[child('deep','different')]),false);
  assert.equal(parent.minions[0].address.parentSessionId,'first');
  assert.equal(desk.minions,undefined);
  assert.deepEqual(roomRows(rows.filter(r=>r!==desk),project),[]);
});

test('minion art and overflow buttons stay in the room without overlapping siblings or any desk',()=>{
  for (const [width,height] of [[320,145],[390,160],[768,208],[1048,208],[1600,280],[1280,680]]) {
    const capacity=floorCapacity(width);
    for (const n of [1,2,3,4,capacity,capacity+1,48]) {
      const items=Array.from({length:n},(_,i)=>({id:'id'+i,minions:Array.from({length:5},(_,j)=>({id:i+'-'+j}))}));
      const bays=stripBays(n,capacity,width,height);
      for (const plan of [floorPlan(n,capacity),studioStrip(n,capacity,bays)]) for (const zoom of [false,true]) {
        const size=roomSize(plan,width,height,zoom,true), spots=minionSpots(plan,size,items);
        if (size.overview) { assert.equal(spots.length,0);continue; }
        const occupied=items.map((_,i)=>{
          const {x,y}=plan.seats[seatNumber(i)];
          return {x:x*size.scale,y:(y-31)*size.scale,r:size.hit/2};
        });
        for (const spot of spots) {
          const x=spot.x*size.scale,y=spot.y*size.scale,r=spot.diameter/2;
          assert(r>=12 && y>r && y<=size.height-r);
          assert(x-91*size.scale>r && x-91*size.scale<=size.width-r);
          assert(occupied.every(p=>Math.hypot(x-p.x,y-p.y)>=p.r+r));
          occupied.push({x,y,r});
        }
        for (const parent of items) {
          const cluster=spots.filter(s=>s.parent===parent);
          assert.equal(cluster.reduce((n,s)=>n+(s.extra||1),0),5,
            JSON.stringify({width,height,n,zoom,strip:plan.strip,id:parent.id}));
          assert(cluster.length<=4);
        }
      }
    }
  }
});

test('animation scheduler pauses, preserves the current pose and releases observers and frames', (t) => {
  const calls = [],
    frames = new Map(),
    doc = new EventTarget();
  let next = 0,
    watch,
    disconnected = false;
  for (const name of ['document', 'IntersectionObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  globalThis.document = doc;
  globalThis.IntersectionObserver = class {
    constructor(cb) {
      watch = (isIntersecting) => cb([{ isIntersecting }]);
    }
    observe() {}
    disconnect() {
      disconnected = true;
    }
  };
  globalThis.requestAnimationFrame = (cb) => {
    frames.set(++next, cb);
    return next;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  function frame(time) {
    assert.equal(frames.size, 1);
    const [[id, fn]] = frames;
    frames.delete(id);
    fn(time);
  }
  const controller = animateStudio({ stage: {} }, () => ({
    companion(seat, bot, time, elapsed, still, hello) {
      calls.push({ seat, bot, time, elapsed, still, hello });
    },
  }));
  const bot = { id: 'a', pose: 0, seat: 2 };
  controller.update([bot], true);
  assert.equal(frames.size, 0);
  assert.equal(calls.at(-1).still, true);
  controller.update([bot], false);
  const start = calls.at(-1).bot;
  controller.wave(true);
  frame(0);
  frame(37);
  assert.equal(calls.at(-1).bot, start);
  assert.equal(calls.at(-1).still, false);
  assert.equal(calls.at(-1).hello, true);
  assert(calls.at(-1).elapsed > 0);
  controller.update([{ ...bot, pose: 3 }], false);
  assert.equal(calls.at(-1).bot.v, 3);
  watch(false);
  assert.equal(frames.size, 0);
  watch(true);
  assert.equal(frames.size, 1);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(frames.size, 0);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(frames.size, 1);
  controller.update([{ ...bot, pose: null }], false);
  assert.equal(frames.size, 0);
  controller.update([bot], false);
  controller.dispose();
  assert.equal(disconnected, true);
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(frames.size, 0);
});

test('built studio mounts in native slots without the design study controls or sample chats', () => {
  const root = join(runtime, 'node_modules', '@deepseek-ai');
  const client = (name) => readFileSync(join(root, 'dsh-client-ui-' + name, 'lib', 'client.js'), 'utf8');
  const workspace = client('workspace');
  for (const text of [
    'qc-desk',
    'qc-companion',
    'conversation.hero.brand.mark',
    'conversation.header.leading',
    'qomposer-room',
    'Back to room',
  ])
    assert(workspace.includes(text), text);
  assert.doesNotMatch(
    workspace,
    /Preview agent|Preview state|Refine the header|Review shortcuts|data-pose="demo"/,
  );
  assert.match(client('conversation'), /studioSession:sessionId,blank/);
  const html = readFileSync(join(root, 'dsh-web-frontend', 'dist', 'index.html'), 'utf8');
  assert(html.includes('QC Figtree') && html.includes('SIL OPEN FONT LICENSE'));
  assert(!html.includes('url(qc-figtree)'));
});

test('floor capacity follows usable width and stops growing in very wide rooms', () => {
  const widths = [0, 280, 320, 359, 360, 390, 545, 792, 1048, 1208, 1688, 4000];
  assert.deepEqual(widths.map(floorCapacity), [4, 4, 4, 4, 5, 5, 7, 9, 12, 14, 16, 16]);
  const phone = floorPlan(24, floorCapacity(390));
  const desktop = floorPlan(24, floorCapacity(1048));
  assert.equal(phone.bases.length, 5);
  assert.equal(desktop.bases.length, 2);
  assert(desktop.width > phone.width && desktop.height < phone.height);
  assert.equal(floorPlan(5, 16).span, 0, 'small groups should keep their original furniture');
  assert.equal(seatNumber(0), 2); // the house bot's first task
  for (const cap of [0, 3, 17, 4.5, NaN]) assert.equal(floorPlan(8, cap), null);
  assert.equal(floorPlan(50000), null);
  assert.equal(floorPlan(-1), null);
});

test('all capacities keep centered rows, shelf clearance and stable portrait IDs', () => {
  for (let capacity = 4; capacity <= 16; capacity++) verifyFloors(capacity);
});

function verifyFloors(capacity) {
  for (let size = 0; size <= illustratedLimit; size++) {
    const plan = floorPlan(size, capacity);
    const center = 360 + plan.span / 2;
    assert.equal(plan.seats.length, Math.max(3, size));
    assert.equal(plan.bases.length, Math.max(1, Math.ceil(size / capacity)));
    assert.equal(plan.height, plan.bases.at(-1) + 49);
    assert(plan.height <= 4096 && plan.width + 182 <= 2048);
    for (const [floor, base] of plan.bases.entries()) {
      const desks = plan.seats.slice(floor * capacity, (floor + 1) * capacity);
      const rows = Map.groupBy(desks, (s) => s.y);
      assert(rows.size > 0 && rows.size <= 2);
      for (const [y, row] of rows) {
        assert.equal(row.reduce((sum, s) => sum + s.x, 0) / row.length, center);
        for (const s of row) {
          const edge = Math.max(0, Math.abs(s.x - center) - plan.span / 2) * 0.484;
          assert(y + 47 <= base - edge, 'desk extends past the front of its floor');
          if (floor) assert(y - 70 >= plan.bases[floor - 1] - edge + 18, 'bot hits the upper floor');
        }
      }
      if (desks.length === capacity) {
        assert.deepEqual([...rows.values()].map((row) => row.length), [Math.floor(capacity / 2), Math.ceil(capacity / 2)]);
      }
    }
    if (size > capacity) {
      const full = Math.floor((size - 1) / capacity);
      const previous = floorPlan(full * capacity, capacity);
      assert.deepEqual(plan.seats.slice(0, full * capacity), previous.seats);
      assert.deepEqual(plan.bases.slice(0, full), previous.bases);
    }
    const buttons = new Set();
    for (let i = 0; i < size; i++) {
      const seat = seatNumber(i);
      assert.equal(floorNumber(i, capacity), Math.floor(seat / capacity) + 1);
      const pos = plan.seats[seat];
      const point = deskPoint(pos, plan);
      assert(Math.abs((parseFloat(point.left) * plan.width) / 100 + 91 - pos.x) < 0.01);
      assert(Math.abs((parseFloat(point.top) * plan.height) / 100 + 31 - pos.y) < 0.01);
      buttons.add(point.top + ',' + point.left);
    }
    assert.equal(buttons.size, size);
  }
}

test('fit, zoom and narrow screens keep the desk hit areas apart and tall buildings scroll vertically', () => {
  for (const [w, h] of [[280, 190], [304, 430], [320, 555], [390, 675], [545, 900], [612, 224], [1048, 680], [1688, 920]]) {
    const capacity = floorCapacity(w);
    for (let n = 1; n <= illustratedLimit; n++) {
      const plan = floorPlan(n, capacity);
      const fit = roomSize(plan, w, h, false);
      const zoom = roomSize(plan, w, h, true);
      assert(fit.width <= w + 0.01 && fit.height <= h + 0.01);
      assert(zoom.scale > fit.scale && !zoom.overview);
      if (n > capacity && fit.overview && w >= 304) assert(zoom.width <= w + 0.01);
      for (const size of [fit, zoom]) {
        if (size.overview) continue;
        assert(size.hit >= 44);
        const desks = Array.from({ length: n }, (_, i) => plan.seats[seatNumber(i)]);
        for (const [i, a] of desks.entries()) {
          for (const b of desks.slice(i + 1))
            assert(Math.hypot(a.x - b.x, a.y - b.y) * size.scale >= size.hit, 'desk overlap');
        }
      }
    }
  }
});

test('compact archives wrap whole floors, and zoom maps each floor back to its agents', () => {
  for (const count of [49, 50, 51, 300, 50000]) {
    for (const [width, height] of [[320, 560], [390, 670], [545, 900], [1048, 680], [1688, 480]]) {
      const capacity = floorCapacity(width);
      const map = archivePlan(count, width, height, capacity);
      assert.equal(map.floors, Math.ceil(count / capacity));
      for (let i = 0; i < map.floors; i++) {
        const [x, y] = map.origin(i);
        for (const pos of [1.9, capacity + 0.9]) {
          assert(x + pos * map.step <= width && y + 0.5 * map.step <= height);
          assert.equal(map.locate(x + pos * map.step, y + 0.5 * map.step), i);
        }
      }
      assert.equal(map.locate(-1, -1), 0);
      assert.equal(map.locate(width, height), map.floors - 1);
    }
  }
});

test('only an ordinary launch opens the room, respecting links, mount paths and active panels', () => {
  const page = { location: { pathname: '/' }, document: { querySelector: () => null } };
  assert(startsInRoom(page, null));
  assert(!startsInRoom(page, 'plugins'));
  for (const location of [{ search: '?session=A' }, { hash: '#A' }, { pathname: '/projects' }])
    assert(!startsInRoom({ ...page, location: { ...page.location, ...location } }, null));
  page.document.querySelector = () => ({ content: '/studio/' });
  assert(!startsInRoom(page, null));
  page.location.pathname = '/studio/';
  assert(startsInRoom(page, null));
});

test('project choice and styles are scoped by device login, bounded and independent of titles or paths', () => {
  let saved = null,
    login = 'a'.repeat(32);
  const page = {
    document: { querySelector: (q) => (q.includes('orbit-remote') ? {} : { content: login }) },
    sessionStorage: {
      getItem: () => saved,
      setItem: (_, s) => (saved = s),
      removeItem: () => {
        saved = null;
      },
    },
  };
  const prefs = roomStyles(page);
  assert.equal(prefs.dock,'strip');
  for (const mode of ['expanded','strip','hidden']) {
    prefs.setDock(mode);
    assert.equal(roomStyles(page).dock,mode);
  }
  prefs.setDock('unexpected');
  assert.equal(prefs.dock,'hidden');
  prefs.set('w1', 3);
  prefs.select('w1');
  prefs.set('w2', 2);
  prefs.set('w1', 4);
  prefs.set('/desktop/name', 2);
  prefs.select('/desktop/name');
  assert.equal(roomStyles(page).project, 'w1');
  assert.equal(roomStyles(page).get('w1'), 3);
  assert.equal(roomStyles(page).get('w2'), 2);
  assert(!saved.includes('desktop'));
  login = 'b'.repeat(32);
  assert.equal(roomStyles(page).project, undefined);
  assert.equal(roomStyles(page).dock,'strip');
  assert.notEqual(roomStyles(page).get('w1'), 3);
  for (let i = 0; i < 160; i++) prefs.set('w' + i, 2);
  assert.equal(JSON.parse(saved).styles.length, 128);
  prefs.clear();
  assert.equal(prefs.project, undefined);
  assert.equal(saved, null);
  page.sessionStorage.getItem = () => {
    throw Error('blocked');
  };
  assert.doesNotThrow(() => roomStyles(page));
});

test('folder setup accepts only one name, rechecks access and retries adoption without a second mkdir', async () => {
  const events = [];
  let online = true,
    created;
  const api = {
    allowed: () => online,
    mkdir: async (parent, name) => {
      events.push([parent, name]);
      return 'host-selected-path';
    },
    onCreated: (path) => {
      created = path;
    },
    adopt: async ({ path }) => {
      events.push(path);
      throw Error('unavailable');
    },
  };
  for (const name of ['', '..', '.', 'a/b', 'a\\b', 'x:', 'foo.', ' a', 'NUL', 'COM1.txt', 'x\0y']) {
    assert(!validFolder(name));
    await assert.rejects(addProject({ parent: 'root', name }, api));
  }
  assert.deepEqual(events, []);
  const input = { parent: 'root', name: 'Paper Kite' };
  await assert.rejects(addProject(input, api), /unavailable/);
  assert.deepEqual(events, [['root', 'Paper Kite'], 'host-selected-path']);
  api.adopt = async ({ path }) => {
    events.push(path);
    return { workspaceId: 'p' };
  };
  await addProject({ ...input, created }, api);
  await addProject({ parent: 'known-existing' }, api);
  assert.deepEqual(events.slice(2), ['host-selected-path', 'known-existing']);
  api.onCreated = () => {
    online = false;
  };
  await assert.rejects(addProject(input, api));
  assert.equal(events.length, 5);
  await assert.rejects(addProject({ parent: 'anything' }, api));
  assert.equal(events.length, 5);
});

test('counts stay within each project and include waiting agents outside the original three desks', () => {
  const rows = Array.from({ length: 24 }, (_, i) => ({
    id: String(i),
    project: { workspaceId: 'x' },
    state: i === 3 ? 'running' : 'idle',
    pending: i === 22,
  }));
  rows.push({ id: 'other', project: { workspaceId: 'y' }, pending: true });
  const counts = projectStats(rows);
  assert.deepEqual(counts.get('x'), { total: 24, active: 1, waiting: 1 });
  assert.deepEqual(counts.get('y'), { total: 1, active: 0, waiting: 1 });
  assert.equal(projectStats(null).size, 0);
});
