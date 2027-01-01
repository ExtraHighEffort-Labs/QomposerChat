import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import {
  blinkAt, cheerAt, cheerLength, faultAt, gazeAt, idleAt, restMood, robotCoat, robotFace, robotFor,
  robotGear, robotMode, robotParts, robotShape, robotTone, robotTraits,
  minionTraits, minionPose, minionLook,
} from '../src/ui/studio-robot.js';
import { createStudioArt } from '../src/ui/studio-art.js';
import { animateStudio } from '../src/ui/studio-motion.js';
import { floorPlan } from '../src/ui/studio-floor.js';

const ids = Array.from({ length: 600 }, (_, i) => 'session-' + i.toString(36));
test('minions have stable faces, family enamel and independent motion that freezes when paused',()=>{
  const bots=ids.slice(0,80).map(id=>minionTraits(id,'parent'));
  assert.equal(new Set(bots.map(bot=>bot.hat)).size,4);
  assert.equal(new Set(bots.map(bot=>bot.body)).size,3);
  assert.equal(new Set(bots.map(bot=>bot.eyes)).size,3);
  assert.equal(new Set(bots.map(bot=>bot.phase)).size,bots.length);
  for (const [i,bot] of bots.entries()) {
    assert.deepEqual(bot,minionTraits(ids[i],'parent'));
    assert.equal(minionLook(bot).coat.accent,robotCoat(robotTraits('parent')).accent);
    assert.equal(minionLook(bot,true).coat.shell,robotCoat(robotTraits('parent'),true).shell);
    for (const mode of ['typing','reading','complete','idle','failed','offline','waiting']) {
      const pose=(t,still)=>minionPose(bot,mode,t,t,true,still);
      assert.deepEqual(pose(.1,true),pose(22,true));
      assert(Object.values(pose(.2,false)).every(Number.isFinite));
    }
    assert(minionPose(bot,'complete',.2,.2,true,false).lift>5);
    assert.notEqual(minionPose(bot,'reading',.3,.3,true,false).gaze,0);
    assert.notEqual(minionPose(bot,'typing',.3,.3,true,false).hands,0);
  }
});
const activities = ['thinking', 'typing', 'reading', 'shell', 'working'];
const bot = (activity, pose, extra) => ({
  id: 'one', activity, pose, v: pose ?? 2, unknown: pose == null, start: 0, ...extra,
});
const everyState = [
  ...activities.map((name) => bot(name, 0)),
  bot('unknown', 0), bot(undefined, 0), bot('waiting', 1), bot('failed', 3), bot('complete', 2), bot('idle', 2),
  bot('unknown', null), bot('typing', null),
];

// Record drawing calls. Non-finite geometry and leaked canvas state would
// otherwise go unnoticed, since a browser silently ignores both.
function recorder() {
  const calls = [];
  const states = [];
  const ctx = new Proxy({}, {
    get(target, name) {
      if (name in target) return target[name];
      if (name === 'getImageData') return () => ({ data: [] });
      return (...args) => {
        for (const n of args) if (typeof n === 'number') assert(Number.isFinite(n), String(name));
        if (name === 'save') states.push({ ...target });
        if (name === 'restore') {
          assert(states.length, 'unmatched restore');
          Object.assign(target, states.pop());
        }
        calls.push([name, ...args.map((a) => (a instanceof globalThis.Path2D ? a.d : a))]);
        if (/Gradient$/.test(name)) return { addColorStop: (at, color) => assert.match(color, /^(#|rgb)/) };
      };
    },
    set(target, name, value) {
      assert(value !== undefined && !Number.isNaN(value), String(name));
      target[name] = value;
      calls.push([name, typeof value === 'object' ? 'gradient' : value]);
      return true;
    },
  });
  ctx.globalAlpha = 1;
  return {
    canvas: { getContext: () => ctx },
    take() {
      assert.equal(states.length, 0, 'canvas state leaked');
      return JSON.stringify(calls.splice(0));
    },
  };
}
function withPath(t) {
  const old = globalThis.Path2D;
  globalThis.Path2D = class {
    constructor(d) {
      assert.doesNotMatch(d, /NaN|undefined|Infinity/);
      this.d = d;
    }
  };
  t.after(() => {
    if (old) globalThis.Path2D = old;
    else delete globalThis.Path2D;
  });
}

test('a session keeps one design while a project shows a wide mix of robots', () => {
  for (const id of ids) {
    const first = robotTraits(id);
    assert.equal(robotFor({ id, seat: 1 }), robotFor({ id, seat: 40 }), 'moving desks must not change the bot');
    assert.deepEqual(first, robotTraits(id));
    assert(Object.isFrozen(first));
  }
  // The recipe is part of a chat's identity. Changing it reshuffles every bot.
  const { seed, phase, tempo, ...design } = robotTraits('session-a');
  assert.deepEqual(design, {
    head: 'boxy', ears: 'pods', topper: 'mast', body: 'barrel', eyes: 'slit', gear: 'none', panel: 'ring', palette: 2,
  });
  assert.equal(seed, 4132730612);
  assert(phase >= 0 && phase < 1 && tempo >= 0.88 && tempo < 1.14);
  for (const [name, options] of Object.entries(robotParts)) {
    const counts = Map.groupBy(ids, (id) => robotTraits(id)[name]);
    assert.equal(counts.size, options.length, name);
    for (const group of counts.values()) assert(group.length >= ids.length / options.length / 3, name + ' is lopsided');
  }
  const looks = new Set(ids.slice(0, 16).map((id) => {
    const b = robotTraits(id);
    return [b.head, b.ears, b.topper, b.palette].join();
  }));
  assert(looks.size >= 15, 'neighbors should not be twins');
  assert.equal(robotFor({ id: null, seat: 2, house: true }), robotTraits(null));
  assert.equal(robotFor({ seat: 3 }), robotTraits('seat:3'));
  assert.notEqual(robotFor({ seat: 3 }), robotFor({ seat: 4 }));
});

test('traits stay the same after the design cache is emptied', () => {
  const before = ids.slice(0, 20).map((id) => ({ ...robotTraits(id) }));
  for (let i = 0; i < 1100; i++) robotTraits('filler-' + i);
  assert.deepEqual(ids.slice(0, 20).map((id) => ({ ...robotTraits(id) })), before);
});

test('status outranks activity and missing detail stays neutral', () => {
  for (const name of activities) assert.equal(robotMode({ pose: 0, activity: name }), name);
  assert.equal(robotMode({ pose: 0 }), 'working');
  for (const wrong of ['unknown', 'failed', 'complete', 'idle', 'constructor', null])
    assert.equal(robotMode({ pose: 0, activity: wrong }), 'working');
  for (const name of [...activities, 'complete', undefined]) {
    assert.equal(robotMode({ pose: 1, activity: name }), 'waiting');
    assert.equal(robotMode({ pose: 3, activity: name }), 'failed');
    assert.equal(robotMode({ pose: null, activity: name }), 'offline');
    assert.equal(robotMode({ v: 2, unknown: true, activity: name }), 'offline');
  }
  assert.equal(robotMode({ pose: 2, activity: 'complete' }), 'complete');
  assert.equal(robotMode({ pose: 2, activity: 'typing' }), 'idle');
  assert.equal(robotMode(), 'offline');
  for (const mode of ['working', 'waiting', 'failed', 'complete', 'idle', 'offline', ...activities]) {
    assert.match(robotTone[mode], /^#[0-9a-f]{6}$/);
    assert(restMood[mode]);
  }
});

test('every design has complete shapes, colors and expressions', () => {
  for (const id of ids.slice(0, 200)) {
    const traits = robotTraits(id),
      look = robotShape(traits);
    for (const night of [false, true]) {
      const coat = robotCoat(traits, night);
      for (const [d, fill, stroke] of [...look.ears, ...look.topper.parts]) {
        assert.match(d, /^M/);
        for (const color of [fill, stroke]) if (color) assert(coat[color], color);
      }
    }
    for (const mood of new Set([...Object.values(restMood), 'relax'])) {
      const marks = robotFace(traits, mood);
      assert(marks.length >= 1);
      for (const mark of marks) for (const n of mark.slice(1)) assert(Number.isFinite(n));
      for (const [d, color] of robotGear(traits, mood)) {
        assert.doesNotMatch(d, /NaN|undefined/);
        assert(robotCoat(traits)[color], color);
      }
    }
  }
});

test('blinks, glances, naps, stretches and faults repeat exactly but never in lockstep', () => {
  const sample = (fn, id) => Array.from({ length: 1800 }, (_, i) => fn(robotTraits(id), i / 30));
  for (const fn of [blinkAt, gazeAt, idleAt, faultAt]) {
    assert.deepEqual(sample(fn, 'a'), sample(fn, 'a'));
    assert.notDeepEqual(sample(fn, 'a'), sample(fn, 'b'));
  }
  const acts = new Set();
  for (const id of ids.slice(0, 40)) {
    let closed = 0;
    for (const open of sample(blinkAt, id)) {
      assert(open >= 0.09 && open <= 1);
      if (open < 0.5) closed++;
    }
    assert(closed > 20 && closed < 220, 'eyes should be open most of the minute');
    for (const [x, y] of sample(gazeAt, id)) assert(Math.abs(x) <= 1 && Math.abs(y) <= 1);
    let old = 0;
    for (const { act, amount } of sample(idleAt, id)) {
      assert(amount >= 0 && amount <= 1);
      assert(Math.abs(amount - old) < 0.25, 'idle moves should ease, not jump');
      old = amount;
      if (amount > 0.9) acts.add(act);
    }
    // Faults jolt at most once every five seconds, far below flashing limits.
    const jolts = sample(faultAt, id).filter((f, i, all) => f.glitch > 0 && !all[i - 1]?.glitch);
    assert(jolts.length >= 8 && jolts.length <= 13);
  }
  assert.deepEqual([...acts].sort(), ['glance', 'nod', 'stretch']);
});

test('only a turn seen finishing gets a short celebration', () => {
  assert(cheerAt(1, true) > 0.9);
  assert.equal(cheerAt(1, false), 0);
  assert.equal(cheerAt(1), 0);
  assert.equal(cheerAt(cheerLength, true), 0);
  assert(cheerLength <= 3);
});

test('each activity has its own companion animation, and a still one never changes', (t) => {
  withPath(t);
  for (const night of [false, true]) {
    const { canvas, take } = recorder();
    const art = createStudioArt({ stage: canvas, night });
    take();
    const paint = (state, time, still, hello = false) => {
      art.companion(1, state, time, time - state.start, still, hello);
      return take();
    };
    const stills = new Set();
    for (const base of everyState) {
      const state = { ...base };
      const first = paint(state, 0, true);
      stills.add(first);
      for (const time of [0.4, 3, 11.2]) assert.equal(paint(state, time, true), first, 'reduced motion moved');
      if (state.unknown) continue;
      paint(state, 4, false);
      assert.notEqual(paint(state, 4.5, false), paint(state, 5, false), state.activity);
      for (let i = 0; i < 90; i++) paint(state, 5 + i * 0.37, false, i % 30 > 26);
    }
    // Missing running detail is one neutral pose. So is every offline bot.
    assert.equal(stills.size, everyState.length - 3);
  }
});

test('two sessions with the same activity move at different moments', (t) => {
  withPath(t);
  const rotations = (id) => {
    const { canvas, take } = recorder();
    const art = createStudioArt({ stage: canvas });
    const state = bot('typing', 0, { id });
    return Array.from({ length: 12 }, (_, i) => {
      art.companion(0, state, 5 + i / 30, 5 + i / 30, false, false);
      return JSON.parse(take()).filter((call) => call[0] === 'rotate').map((call) => call[1]);
    });
  };
  assert.notDeepEqual(rotations('a'), rotations('b'));
  assert.deepEqual(rotations('c'), rotations('c'));
});

test('a full room draws every state, keeps empty desks clear and holds still when paused', (t) => {
  withPath(t);
  const back = recorder(),
    front = recorder();
  const plan = floorPlan(everyState.length, 6);
  const paint = createStudioArt({ canvas: back.canvas, surface: front.canvas, plan });
  const seats = everyState.map((state, i) => ({ ...state, id: 'room-' + i }));
  front.take();
  paint(1, seats, true);
  const still = front.take();
  paint(9, seats, true);
  assert.equal(front.take(), still);
  paint(9, seats, false);
  const live = front.take();
  assert.notEqual(live, still);
  // Foreground stays transparent. It is cleared, never filled edge to edge.
  assert.equal(JSON.parse(live)[0][0], 'clearRect');
  paint(9.2, seats.map((s, i) => (i % 2 ? null : s)), false);
  assert(front.take().length < live.length);
  const small = createStudioArt({ canvas: back.canvas, surface: front.canvas });
  small(1, [null, null, { v: 1, start: 0, house: true }], true);
  front.take();
  const helpers=everyState.map((state,i)=>({...state,id:'mini-'+i,deskId:'desk',entered:true,
    spot:{x:180+i*22,y:280,scale:1}}));
  const family=[null,null,bot('idle',2,{id:'desk'}),...helpers];
  small(.2,family,true);
  const paused=front.take();
  small(20,family,true);
  assert.equal(front.take(),paused);
  small(.2,family,false);
  assert.notEqual(front.take(),paused);
});

test('activity changes restart one bot and entrances only follow a live change', (t) => {
  for (const name of ['document', 'IntersectionObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    });
  }
  let next;
  globalThis.document = new EventTarget();
  delete globalThis.IntersectionObserver;
  globalThis.requestAnimationFrame = (fn) => ((next = fn), 1);
  globalThis.cancelAnimationFrame = () => (next = undefined);
  let seen, still;
  const room = animateStudio({ surface: {} }, () => (_, seats, paused) => ([seen, still] = [seats, paused]));
  const row = (id, activity, pose, seat) => ({ id, activity, pose, seat });
  room.update([row('a', 'typing', 0, 0), row('b', 'complete', 2, 1)], false);
  const [a, b] = seen;
  assert.equal(a.activity, 'typing');
  assert(!a.entered && !b.entered, 'opening a room should not celebrate old work');
  next(0);
  next(40);
  room.update([row('a', 'typing', 0, 0), row('b', 'complete', 2, 1)], false);
  assert(seen[0] === a && seen[1] === b, 'an unchanged row must keep its clock');
  room.update([row('a', 'shell', 0, 0), row('b', 'complete', 2, 1)], false);
  assert(seen[0] !== a && seen[0].entered && seen[0].start > a.start);
  assert.equal(seen[1], b);
  room.update([row('b', 'complete', 2, 0), row('a', 'complete', 2, 1)], false);
  assert.equal(seen[0].entered, false, 'changing desks is not a new result');
  assert.equal(seen[1].entered, true);
  room.update([row('b', 'complete', 2, 0), row('a', 'unknown', null, 1)], false);
  assert(seen[1].unknown);
  room.update([row('b', 'complete', 2, 0), row('a', 'complete', 2, 1)], false);
  assert.equal(seen[1].entered, false, 'reconnecting should not celebrate again');
  room.update([row('b', 'failed', 3, 0), row('a', 'complete', 2, 1)], true);
  assert.equal(seen[0].entered, false);
  assert.equal(still, true);
  assert.equal(next, undefined, 'reduced motion must not schedule frames');
  room.dispose();
});

test('list portraits share the room design and follow the session, not its desk', async (t) => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/ui/studio-shared.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', jsxFactory: 'React.createElement', logLevel: 'silent',
  });
  const old = globalThis.React;
  globalThis.React = {
    createElement: (type, props, ...children) => ({ type, props, children: children.flat(9).filter(Boolean) }),
  };
  t.after(() => {
    if (old) globalThis.React = old;
    else delete globalThis.React;
  });
  const { Avatar } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text));
  const draw = (props) => JSON.stringify(Avatar(props));
  for (const id of ids.slice(0, 60)) {
    const image = draw({ id, seat: 1, state: 'running' });
    assert.equal(image, draw({ id, seat: 7, state: 'running' }));
    assert.doesNotMatch(image, /NaN|Infinity/);
    const look = robotShape(robotTraits(id));
    for (const d of [look.shell, look.screen, look.body, ...look.ears.map((p) => p[0])]) assert(image.includes(d));
  }
  const states = ['running', 'question', 'failed', 'complete', 'idle', 'unknown'].map((state) => draw({ id: 'a', state }));
  assert.equal(new Set(states).size, states.length);
  assert.notEqual(draw({ id: 'a', state: 'running', activity: 'thinking' }), states[0]);
  assert.notEqual(draw({ seat: 1, state: 'idle' }), draw({ seat: 2, state: 'idle' }));
  assert.equal(Avatar({ id: 'a', state: 'idle' }).props['aria-hidden'], 'true');
});
