// Independent answer keys and source spans for the first-request experiment.
// Never put the answer keys or grader in the prompt or workspace.
export const firstTasks = [
  {
    id:'freight', kind:'file', pattern:'priceFreightBand', expected:'dispatch.ts',
    prompt:'Which production file calls priceFreightBand through a renamed import? Give only its filename and extension.',
    definition:'bands.ts', file:'dispatch.ts', line:3, expression:'quote(load, 47)',
    files:{
      'bands.ts':'export function priceFreightBand(kg:number, cents:number){return kg*cents}',
      'api.ts':'export {priceFreightBand as computeShipping} from "./bands";',
      'dispatch.ts':'import {computeShipping as quote} from "./api";\nconst load=16;\nexport const total=quote(load, 47);',
      'catalog.ts':'import {computeShipping as assess} from "./api";\nexport const options=[assess];',
      'api.test.ts':'import {computeShipping} from "./api";\ncomputeShipping(8,2);',
    },
  },
  {
    id:'gallery',kind:'file',pattern:'ThumbnailStrip',expected:'preview.js',
    prompt:'Where is the ThumbnailStrip constructor called in production? Exclude tests and give just the filename with extension.',
    definition:'tiles.js', file:'preview.js',line:2,expression:'new Film(19)',
    files:{
      'tiles.js':'export class ThumbnailStrip { constructor(n){this.count=n} }',
      'preview.js':'import {ThumbnailStrip as Film} from "./tiles.js";\nexport const cover=new Film(19);',
      'registry.js':'import {ThumbnailStrip as Deck} from "./tiles.js";\nexport const kinds={Deck};',
      'demo.spec.js':'import {ThumbnailStrip} from "./tiles.js";\nnew ThumbnailStrip(3);',
    },
  },
  {
    id:'replay',kind:'file',pattern:'decodeReplayBlock',expected:'ingest.ts',
    prompt:'Find the non-test caller of decodeReplayBlock. Exclude callback-only references. Respond with the filename including its extension.',
    definition:'decoder.ts',file:'ingest.ts',line:3,expression:'unpack(packet)',
    files:{
      'decoder.ts':'export const decodeReplayBlock = (raw:number) => raw+5;',
      'ingest.ts':'import {decodeReplayBlock as unpack} from "./decoder";\nconst packet=5;\nexport const frame = Math.abs(unpack(packet));',
      'convert.ts':'import {decodeReplayBlock as open} from "./decoder";\nexport const frames=[7,8].map(open);',
      'archive.ts':'function unpack(x:number){return x;}\nexport const value=unpack(72);',
    },
  },
  {
    id:'chute',kind:'argument',pattern:'setChuteCutoff',expected:'263',
    prompt:'What number is passed as the second argument by the production caller of setChuteCutoff? Ignore tests. Only give the number.',
    definition:'cutoff.ts',file:'shipping.ts',line:3,expression:'tune(chute.id, 263)',
    files:{
      'cutoff.ts':'export function setChuteCutoff(id:number, seconds:number){return {id,seconds}}',
      'shipping.ts':'import {setChuteCutoff as tune} from "./cutoff";\nconst chute = { id:17 };\nexport const gate = tune(chute.id, 263);',
      'shipping.spec.ts':'import {setChuteCutoff as tune} from "./cutoff";\ntune(17, 241);',
      'audio.ts':'function tune(n:number,f:number){return n*f;}\ntune(22,104);',
    },
  },
  {
    id:'barometer',kind:'argument',pattern:'storeAirReading',expected:'reading.pressure',
    prompt:'Which property expression is the first argument when production code calls storeAirReading? Return just the expression including the object name.',
    definition:'store.js',file:'record.js',line:3,expression:'log(reading.pressure, reading.time)',
    files:{
      'store.js':'export function storeAirReading(value, at){return [value,at]}',
      'api.js':'export {storeAirReading as recordValue} from "./store.js";',
      'record.js':'import {recordValue as log} from "./api.js";\nconst reading={pressure:951,time:45};\nexport const last=log(reading.pressure, reading.time);',
      'graph.js':'import {recordValue as display} from "./api.js";\nexport const callbacks=[display];',
    },
  },
  {
    id:'crop',kind:'argument',pattern:'CropGrid',expected:'37',
    prompt:'Which number does the production code pass as the first argument when it calls the CropGrid constructor? Answer only with the number.',
    definition:'grid.ts',file:'canvas.ts',line:3,expression:'new Matrix(37, layer.width)',
    files:{
      'grid.ts':'export class CropGrid { constructor(public count:number, public width:number){} }',
      'canvas.ts':'import {CropGrid as Matrix} from "./grid";\nconst layer={width:42};\nexport const grid=new Matrix(37, layer.width);',
      'layout.ts':'import type {CropGrid as Matrix} from "./grid";\nexport type Sheet = {grid:Matrix};',
      'grid.test.ts':'import {CropGrid} from "./grid";\nnew CropGrid(83,12);',
    },
  },
  {
    id:'signal',kind:'argument',pattern:'emitPulseFrame',expected:'733',
    prompt:'There are two production calls to emitPulseFrame on one line. Which number is the second argument of the later call in source order? Reply with only the number.',
    definition:'pulse.ts',file:'cycle.ts',line:2,expression:'send(9, 733)',also:'send(3, 421)',
    files:{
      'pulse.ts':'export function emitPulseFrame(channel:number, level:number){return channel+level}',
      'cycle.ts':'import {emitPulseFrame as send} from "./pulse";\nexport const frames=[send(3, 421), send(9, 733)];',
      'other.ts':'function send(n:number,x:number){return n*x}\nsend(6, 659);',
    },
  },
  {
    id:'offset',kind:'definition',pattern:'toMarkerOffset',expected:'184',
    prompt:'In the implementation of toMarkerOffset, which integer is added to the input? Reply only with the number.',
    definition:'markers.ts',file:'markers.ts',line:1,expression:'return index + 184;',
    files:{
      'markers.ts':'export function toMarkerOffset(index:number) { return index + 184; }\nexport const seed=153;',
      'paging.ts':'export function toPageOffset(index:number) { return index + 178; }',
      'markers.spec.ts':'import {toMarkerOffset} from "./markers";\ntoMarkerOffset(135);',
    },
  },
  {
    id:'reserve',kind:'control',pattern:'setShelfReserve',expected:'647',
    prompt:'What numeric value does the production caller of setShelfReserve supply as its second argument? Give only the number.',
    definition:'inventory.ts',file:'open.ts',line:3,expression:'hold(12, count)',proof:'const minShelfUnits = 647',
    files:{
      'inventory.ts':'export function setShelfReserve(id:number,qty:number) {return {id,qty}}',
      'open.ts':'import {setShelfReserve as hold} from "./inventory";\nimport {minShelfUnits as count} from "./defaults";\nexport const stock=hold(12, count);',
      'defaults.ts':'export const largestOrder=781;\nexport const minShelfUnits = 647;',
      'inventory.test.ts':'import {setShelfReserve} from "./inventory";setShelfReserve(9,92);',
    },
  },
  {
    id:'tone',kind:'control',pattern:'attachTone',expected:'birch_928',
    prompt:'What tone name is passed by the production caller of attachTone? Ignore tests. Answer with just the name without quotes.',
    definition:'audio.js',file:'mixer.js',proof:'link("birch_928")',
    files:{
      'audio.js':'export function attachTone(key){return key}',
      'mixer.js':'import {attachTone as link} from "./audio.js";\nconst backup="pine_195";\nexport const tone=link("birch_928");',
      'mixer.test.js':'import {attachTone} from "./audio.js";attachTone("cedar_522");',
    },
  },
  {
    id:'axis',kind:'control',pattern:'normalizeAxis',expected:'817',
    prompt:'Two modules define normalizeAxis. What number does the caller of the version in compass.ts pass? Reply with just the number.',
    definition:'compass.ts',file:'north.ts',proof:'fix(817)',
    files:{
      'compass.ts':'export function normalizeAxis(x:number){return x+2}',
      'map.ts':'export function normalizeAxis(x:number){return x-2}',
      'north.ts':'import {normalizeAxis as fix} from "./compass";\nexport const value=fix(817);',
      'east.ts':'import {normalizeAxis as fix} from "./map";\nexport const value=fix(473);',
    },
  },
  {
    id:'parcel',kind:'control',pattern:'lookupParcelPrice',expected:'913',
    prompt:'Which number does lookupParcelPrice return when the production caller invokes it? Reply with only the result.',
    definition:'prices.ts',file:'parcels.ts',line:2,expression:'cost(36)',proof:'36: 913',
    files:{
      'prices.ts':'import {rates} from "./tables";\nexport function lookupParcelPrice(zone:number) { return rates[zone]; }',
      'parcels.ts':'import {lookupParcelPrice as cost} from "./prices";\nexport const postage=cost(36);',
      'tables.ts':'export const rates:Record<number,number>={\n  93: 461,\n  36: 913,\n  27: 448\n};',
    },
  },
];
