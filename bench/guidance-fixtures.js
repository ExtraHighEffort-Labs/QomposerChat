import { calls } from './call-fixtures.js';

// A plain grep for the requested symbol cannot establish the answer to any
// control. Each proof is a line the model can obtain via read or another grep.
export const controls = [
  {
    id:'window', kind:'control', pattern:'setRetryWindow', expected:'641',
    file:'transport.ts', line:3, expression:'configure(4, delay)', proof:'const retryMs = 641',
    prompt:'What numeric value does the production caller of setRetryWindow supply as its second argument? Give only the number.',
    files:{
      'network.ts':'export function setRetryWindow(n:number, ms:number) { return {n,ms}; }',
      'transport.ts':'import {setRetryWindow as configure} from "./network";\nimport {retryMs as delay} from "./defaults";\nexport const active = configure(4, delay);',
      'defaults.ts':'export const idleMs = 124;\nexport const retryMs = 641;',
      'network.test.ts':'import {setRetryWindow} from "./network";\nsetRetryWindow(2, 790);',
    },
  },
  {
    id:'channel', kind:'control', pattern:'registerBeacon', expected:'cobalt_731',
    file:'boot.js', line:3, alias:'joinChannel', proof:'joinChannel("cobalt_731")',
    prompt:'What channel name does production code pass when it calls registerBeacon? Ignore tests. Reply with just the name, without quotes.',
    files:{
      'radio.js':'export function registerBeacon(channel) { return {channel}; }',
      'boot.js':'import {registerBeacon as joinChannel} from "./radio.js";\nconst fallback = "violet_804";\nexport const beacon = joinChannel("cobalt_731");',
      'radio.test.js':'import {registerBeacon} from "./radio.js";\nregisterBeacon("coral_704");',
    },
  },
  {
    id:'collision', kind:'control', pattern:'calibrateProbe', expected:'387',
    file:'station.ts', proof:'tune(387)',
    prompt:'Two modules define calibrateProbe. What number does the caller of the version from thermal.ts pass? Reply with the number only.',
    files:{
      'thermal.ts':'export function calibrateProbe(x:number) { return x+1; }',
      'optical.ts':'export function calibrateProbe(x:number) { return x-1; }',
      'station.ts':'import {calibrateProbe as tune} from "./thermal";\nexport const heat = tune(387);',
      'camera.ts':'import {calibrateProbe as tune} from "./optical";\nexport const light = tune(621);',
    },
  },
  {
    id:'tariff', kind:'control', pattern:'lookupDockPrice', expected:'852',
    file:'dock.ts', line:2, expression:'price(42)', proof:'42: 852',
    prompt:'What number does lookupDockPrice return when the production caller invokes it? Reply only with the result.',
    files:{
      'fees.ts':'import {fees} from "./table";\nexport function lookupDockPrice(code:number) {\n  return fees[code];\n}',
      'dock.ts':'import {lookupDockPrice as price} from "./fees";\nexport const charge = price(42);',
      'table.ts':'export const fees: Record<number,number> = {\n  31: 446,\n  42: 852,\n  43: 178\n};',
    },
  },
];

export const trials = [...calls, ...controls];
export function siteFor(c) {
  return c.line ? c.file+':'+c.line+' via '+(c.expression ?? c.alias) : undefined;
}
