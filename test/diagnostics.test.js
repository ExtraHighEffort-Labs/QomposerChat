import test from 'node:test';
import assert from 'node:assert/strict';
import { compareDiagnostics, diagnosticsMarker } from '../src/intelligence/diagnostics.js';
import { prepare } from '../src/intelligence/semantic.js';

function catalog(source, configs = {}) {
  return {
    files:new Map(Object.keys(source).map(file => [file,{hash:'current'}])),
    stats:{bytes:Object.values(source).reduce((n,text) => n + Buffer.byteLength(text),0)},
    configs:new Map(Object.entries(configs)),
    text(file) {
      assert(Object.hasOwn(source,file), 'unexpected read ' + file);
      return source[file];
    },
  };
}

const before = 'export function price(n:number) {return n}';
const after = 'export function price(n:number, fee:number) {return n + fee}';
const edit = {file:'price.ts',before,after};
const caller = 'import {price as charge} from "./price";\ncharge(4);';
const simple = (prior,current) => compareDiagnostics(catalog({'price.ts':current}),
  [{file:'price.ts',before:prior,after:current}]);

test('removing the final export still finds a caller via the earlier graph',()=>{
  const script='function price(n:number) {return n}';
  const result=compareDiagnostics(catalog({'price.ts':script,'client.ts':caller}),[{...edit,after:script}]);
  assert.match(result.text,/client\.ts:1:\d+ TS2306/);
});

test('an aliased caller through a renamed barrel and tsconfig mapping gets only the new error',()=>{
  const project = catalog({
    'price.ts':after, 'src/api.ts':'export {price as quote} from "../price";',
    'client.ts':'import {quote as cost} from "@/api";\nconst existing:number = "bad";\ncost(4);',
    'unused.ts':'import {price} from "./price";',
    'other.ts':'export function price(n:number) {}\nprice(1);',
  },{'tsconfig.json':'{"compilerOptions":{"paths":{"@/*":["src/*"]}}}'});
  prepare(project);
  const warm = project.semantic;
  project.text = () => assert.fail('baseline should reuse the approved snapshot');
  const result = compareDiagnostics(project,[edit]);
  assert.deepEqual(result.locations,[{file:'client.ts',line:3,column:1,code:2554}]);
  assert(result.text.startsWith(diagnosticsMarker));
  assert.match(result.text,/client\.ts:3:1 TS2554 argument count mismatch/);
  assert.equal(project.semantic,warm);
  assert.equal(warm.getProgram().getSourceFile('/workspace/price.ts').text,after);
});

test('JS callers are checked and no literal or raw compiler message leaves the worker',()=>{
  const replacement = 'export function price(n:"private-literal") {return n}';
  const project = catalog({'price.ts':replacement,'store.js':caller});
  const result = compareDiagnostics(project,[{...edit,after:replacement}]);
  assert.deepEqual(result.locations,[{file:'store.js',line:2,column:8,code:2345}]);
  assert.doesNotMatch(JSON.stringify(result),/private-literal|charge|assignable|Argument of type/);
});

test('renaming an export identifies its broken import, a coordinated edit is clean',()=>{
  const renamed = before.replace('price','total');
  const project = catalog({'price.ts':renamed,'store.ts':caller});
  const result = compareDiagnostics(project,[{...edit,after:renamed}]);
  assert.deepEqual(result.locations,[{file:'store.ts',line:1,column:9,code:2305}]);
  const fixed = caller.replace('price as','total as');
  const updated = compareDiagnostics(catalog({'price.ts':renamed,'store.ts':fixed}),[
    {...edit,after:renamed},{file:'store.ts',before:caller,after:fixed},
  ]);
  assert.equal(updated.text,'');
  assert.deepEqual(updated.locations,[]);
});

test('only newly introduced diagnostics survive line movement and duplicate error codes',()=>{
  const existing = 'export const old:number = "wrong";';
  const added = 'export const extra:number = "new";\n';
  assert.deepEqual(simple(existing,added + existing).locations,[{file:'price.ts',line:1,column:14,code:2322}]);
  assert.equal(simple(existing,'\n\n' + existing).text,'');
  assert.equal(simple(existing,'export const oldPrice = 2;\n' + existing).text,'');
  assert.equal(simple(existing,existing.replace('wrong','still wrong')).text,'');
  assert.equal(simple(existing,before).text,'');
  assert.equal(simple(before,before).text,'');
  assert.equal(simple(before,'console.log("ok");').text,'');
  const project = catalog({'price.ts':after+'\n','store.ts':caller});
  const delta = compareDiagnostics(project,[{...edit,before:after,after:after+'\n'}]);
  assert.deepEqual(delta.locations,[]);
});

test('a proven creation can produce syntax feedback without cascading missing exports',()=>{
  const invalid = 'export const broken = ;';
  const result = compareDiagnostics(catalog({'price.ts':invalid,'store.ts':caller}),
    [{file:'price.ts',before:null,after:invalid}]);
  assert.deepEqual(result.locations,[{file:'price.ts',line:1,column:23,code:1109}]);
  assert.match(result.text,/syntax error/);
  assert.equal(simple(invalid,'\n'+invalid).text,'');
  assert.equal(simple('export const v =','export const v =  ').text,'');
  assert.deepEqual(simple(null,'const v:number="secret";').locations,[{file:'price.ts',line:1,column:7,code:2322}]);
});

test('reject stale or ambiguous changes and unsafe paths, accept LF-normalized native text',()=>{
  const project = catalog({'price.ts':after});
  assert.equal(compareDiagnostics(project,[{...edit,after:before+' '}]).reason,'changed');
  assert.equal(compareDiagnostics(project,[edit,edit]).reason,'baseline');
  assert.equal(compareDiagnostics(project,[{...edit,before:undefined}]).reason,'baseline');
  assert.equal(compareDiagnostics(project,[{...edit,file:'outside.ts'}]).reason,'baseline');
  const unsafe = catalog({'price.ts':after,'fake\n.ts':caller});
  assert.equal(compareDiagnostics(unsafe,[edit]).reason,'path');
  const crlf = catalog({'price.ts':after+'\r\n','store.ts':caller});
  assert.equal(compareDiagnostics(crlf,[{...edit,after:after+'\n'}]).locations[0].code,2554);
});

test('diagnostic count, UTF-8 bytes, project and dependency limits are bounded',()=>{
  const inputs = n => Object.fromEntries(Array.from({length:n},(_,i)=>[i+'.ts',caller]));
  const compare = files => compareDiagnostics(catalog({'price.ts':after,...files}),[edit]);
  assert.equal(compare(inputs(10)).locations.length,4);
  assert.equal(compare(inputs(64)).reason,'limit');
  const result = compare({['運'.repeat(90)+'.ts']:caller,['輸'.repeat(90)+'.ts']:caller});
  assert.equal(result.locations.length,1);
  assert(Buffer.byteLength(result.text)<=512);
  const project = catalog({'price.ts':after});
  project.stats.bytes = (8 << 20)+1;
  assert.equal(compareDiagnostics(project,[edit]).reason,'limit');
  assert.equal(project.semantic,undefined);
});
