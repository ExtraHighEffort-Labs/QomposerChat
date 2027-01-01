// Both variants use these exact prompts and independent keys. Four questions
// can be answered with just a location. The other four need the arguments.
export const calls = [
  {
    id:'toll', kind:'file', pattern:'computeBridgeToll', expected:'passage.ts',
    file:'passage.ts', line:3, alias:'assess', expression:'assess(axles, 29)',
    prompt:'Which production file calls computeBridgeToll through an import alias? Ignore files that only store it. Answer with just the filename and extension.',
    files:{
      'rates.ts':'export function computeBridgeToll(count:number, rate:number) {return count*rate;}',
      'public.ts':'export {computeBridgeToll} from "./rates";',
      'passage.ts':'import {computeBridgeToll as assess} from "./public";\nconst axles = 5;\nexport const toll = assess(axles, 29);',
      'estimate.ts':'import {computeBridgeToll as guess} from "./public";\nexport const policies = [guess];',
      'discount.ts':'export const assess = (x:number) => x / 2;\nexport const amount = assess(38);',
    },
  },
  {
    id:'frame', kind:'file', pattern:'allocateFrame', expected:'camera.js',
    file:'camera.js', line:4, alias:'take', expression:'take(size.width * size.height)',
    prompt:'Which JavaScript file actually invokes allocateFrame after it is re-exported under a new name? Reply only with the filename including its extension.',
    files:{
      'buffer.js':'export function allocateFrame(n) { return new Uint8Array(n); }',
      'video.js':'export {allocateFrame as reserve} from "./buffer.js";',
      'camera.js':'import {reserve as take} from "./video.js";\nconst size = {width: 18, height: 42};\n\nexport const pixels = take(size.width * size.height);',
      'pipeline.js':'import {reserve} from "./video.js";\nexport const prepare = reserve;',
      'camera.test.js':'import {allocateFrame} from "./buffer.js";\nallocateFrame(800);',
    },
  },
  {
    id:'badge', kind:'file', pattern:'VisitorBadge', expected:'entry.ts',
    file:'entry.ts', line:4, alias:'Pass', expression:'new Pass(person.id, 6)',
    prompt:'Where is the VisitorBadge constructor called through an alias in production? Exclude tests and type declarations. Give only the filename with extension.',
    files:{
      'badge.ts':'export class VisitorBadge {constructor(public id:number, public floor:number) {}}',
      'entry.ts':'import {VisitorBadge as Pass} from "./badge";\nconst person = {id: 147};\n\nexport const active = new Pass(person.id, 6);',
      'visitor.ts':'import type {VisitorBadge as Pass} from "./badge";\nexport type Holder = {pass:Pass};',
      'pool.ts':'import {VisitorBadge as Badge} from "./badge";\nexport const types = [Badge];',
      'gate.spec.ts':'import {VisitorBadge} from "./badge";\nnew VisitorBadge(1, 0);',
    },
  },
  {
    id:'stock', kind:'file', pattern:'applyStockDelta', expected:'counts.ts',
    file:'counts.ts', line:5, alias:'adjust', expression:'adjust(previous, change)',
    prompt:'Find the non-test caller of applyStockDelta. A callback passed to another function does not count. Return only the filename including extension.',
    files:{
      'inventory.ts':'export const applyStockDelta = (qty:number, diff:number) => qty+diff;',
      'counts.ts':'import {applyStockDelta as adjust} from "./inventory";\nconst previous = 32;\nconst change = -8;\n\nexport const actual = Math.max(0, adjust(previous, change));',
      'columns.ts':'import {applyStockDelta as display} from "./inventory";\nexport const columns = [2,3,7].map(display);',
      'archive.ts':'// applyStockDelta used to be called here\nexport const active = false;',
      'control.ts':'export const adjust = (n:number) => n + 9;\nexport const check = adjust(0);',
    },
  },
  {
    id:'ramp', kind:'argument', pattern:'setRampDelay', expected:'173',
    file:'conveyor.ts', line:4, alias:'schedule', expression:'schedule(motor.id, 173)',
    prompt:'What number does the production caller of setRampDelay pass as its second argument? Ignore tests. Reply with only the number.',
    files:{
      'ramp.ts':'export function setRampDelay(motor:number, delay:number) {return {motor, delay};}',
      'conveyor.ts':'import {setRampDelay as schedule} from "./ramp";\nconst motor = {id: 29};\n\nexport const config = schedule(motor.id, 173);',
      'jobs.ts':'import {setRampDelay as defer} from "./ramp";\nexport const actions = {defer};',
      'ramp.test.ts':'import {setRampDelay} from "./ramp";\nsetRampDelay(1, 512);',
      'schedule.ts':'export const schedule = (i:number, t:number) => i*t;\nschedule(9, 815);',
    },
  },
  {
    id:'sensor', kind:'argument', pattern:'recordSensorPeak', expected:'sample.high',
    file:'monitor.js', line:3, alias:'save', expression:'save(sample.high, sample.at)',
    prompt:'Which property expression does the production code pass as the first argument when it calls recordSensorPeak? Give just the expression, including the object name.',
    files:{
      'metrics.js':'export function recordSensorPeak(value, at){return {value, at};}',
      'sensors.js':'export {recordSensorPeak as record} from "./metrics.js";',
      'monitor.js':'import {record as save} from "./sensors.js";\nconst sample = {low: 12, high: 56, at: 832};\nexport const peak = save(sample.high, sample.at);',
      'form.js':'import {record} from "./sensors.js";\nexport const handlers = [record];',
      'demo.test.js':'import {recordSensorPeak} from "./metrics.js";\nrecordSensorPeak(event.low, event.time);',
    },
  },
  {
    id:'pool', kind:'argument', pattern:'RenderPool', expected:'13',
    file:'engine.ts', line:3, alias:'Workers', expression:'new Workers(13, scene.id)',
    prompt:'When production code calls the RenderPool constructor, what number does it pass as the first argument? Exclude tests. Answer only with the number.',
    files:{
      'tasks.ts':'export class RenderPool {constructor(public count:number, public sceneId:number){}}',
      'engine.ts':'import {RenderPool as Workers} from "./tasks";\nconst scene = {id: 72};\nexport const pool = new Workers(13, scene.id);',
      'controller.ts':'import type {RenderPool} from "./tasks";\nexport type Controller = {pool: RenderPool};',
      'worker.ts':'import {RenderPool as Pool} from "./tasks";\nexport const WorkerClass = Pool;',
      'load.test.ts':'import {RenderPool} from "./tasks";\nnew RenderPool(27, 31);',
    },
  },
  {
    id:'tile', kind:'argument', pattern:'encodeMapTile', expected:'level',
    file:'layer.ts', line:5, alias:'pack', expression:'pack(tile, level)',
    prompt:'Which local variable is the second argument in the production call to encodeMapTile? Answer with just that variable name, not its value.',
    files:{
      'codec.ts':'export function encodeMapTile(id:number, quality:number) {return id*quality;}',
      'layer.ts':'import {encodeMapTile as pack} from "./codec";\nconst level = 8, zoom = 5;\nconst tile = 6;\nconst scale = zoom + 3;\nexport const row = [pack(tile, level), scale];',
      'palette.ts':'import {encodeMapTile as encode} from "./codec";\nexport const palette = {encode};',
      'layer.spec.ts':'import {encodeMapTile} from "./codec";\nconst zoom = 12;\nencodeMapTile(18, zoom);',
      'extra.ts':'function pack(n:number, q:number){return n+q;}\nconst quality = 11;\npack(1, quality);',
    },
  },
];
