import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseView } from '../src/ui/release-view.js';

const build = '0123456789abcdef';
const available = '1111111111111111';
const rollback = '2222222222222222';
const status = {build,available,rollback,managed:true,busy:false,updating:false,reason:null};

test('release choices contain only fixed actions and their exact current and target builds',()=>{
  assert.deepEqual(releaseView({...status,action:'other',target:rollback,extra:'ignored'}),{
    build,blocked:'',notice:'',labels:{current:'build '+build,update:'build '+available,rollback:'build '+rollback},offers:[
      {action:'update',build,target:available},
      {action:'rollback',build,target:rollback},
    ],
  });
  assert.deepEqual(releaseView({...status,available:null,rollback:null}).offers,[]);
  assert.deepEqual(releaseView({...status,available:build,rollback:build}).offers,[]);
});

test('labels show version and exact build while the confirmation sends only the original choice',()=>{
  const view=releaseView({...status,appVersion:'0.1.1',availableVersion:'0.1.2-rc.1+pc.03',rollbackVersion:'0.1.0'});
  assert.deepEqual(view.labels,{
    current:'v0.1.1 (build '+build+')',update:'v0.1.2-rc.1+pc.03 (build '+available+')',
    rollback:'v0.1.0 (build '+rollback+')',
  });
  assert.deepEqual(view.offers,releaseView(status).offers);
  const mixed=releaseView({...status,appVersion:'0.1.1',availableVersion:'0.1.1'});
  assert.equal(mixed.labels.rollback,'build '+rollback);
  assert.notEqual(mixed.labels.current,mixed.labels.update);
  assert.equal(mixed.offers.length,2);
});

test('incomplete or malformed release status never provides actions',()=>{
  for (const key of Object.keys(status)) {
    const incomplete = {...status};
    delete incomplete[key];
    assert.equal(releaseView(incomplete),null,key);
  }
  for (const patch of [{build:'ABCDEF0123456789'},{available:[available]},{rollback:'short'},
    {busy:0},{updating:null},{managed:'true'},{reason:'constructor'},{reason:['failed']},
    {appVersion:null},{availableVersion:'v0.1.2'},{rollbackVersion:'0.1.01'},
    {appVersion:'1.2.3-01'},{appVersion:'1.2.3+foo..bar'},{rollbackVersion:['1.0.0']}]) {
    assert.equal(releaseView({...status,...patch}),null);
  }
  assert.equal(releaseView(null),null);
});

test('blocked states explain why restart controls are unavailable',()=>{
  assert.match(releaseView({...status,managed:false}).blocked,/unmanaged/);
  assert.match(releaseView({...status,busy:true}).blocked,/active jobs/);
  assert.match(releaseView({...status,updating:true}).blocked,/in progress/);
  assert.match(releaseView({...status,busy:true,managed:false}).blocked,/unmanaged.*busy/);
});

test('an invalid stage suppresses update independently of rollback and previous outcomes',()=>{
  const invalid = releaseView({...status,reason:'invalid_stage'});
  assert.match(invalid.notice,/invalid/);
  assert.deepEqual(invalid.offers,[{action:'rollback',build,target:rollback}]);
  assert.match(releaseView({...status,reason:'rollback'}).notice,/rolled back/);
  assert.match(releaseView({...status,reason:'failed'}).notice,/failed/);
});
