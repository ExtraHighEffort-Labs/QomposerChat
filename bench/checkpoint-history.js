// DSH_PRO_OFFLINE=1 node bench/checkpoint-history.js baseline.mjs [odd sample count] [prior.mjs]
// All versions read the same synthetic files. Cold samples use fresh modules
// and a warm filesystem. Supply comparison copies of src/checkpoints.js.
import assert from 'node:assert/strict';
import { createHash, Hash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

assert.equal(process.env.DSH_PRO_OFFLINE,'1');
assert(process.argv[2],'Supply the baseline src/checkpoints.js as a .mjs file');
const samples=Number(process.argv[3]??7);
assert(Number.isSafeInteger(samples) && samples>=3 && samples%2===1);
const urls=[pathToFileURL(process.argv[2]),new URL('../src/checkpoints.js',import.meta.url)];
const order=['baseline','current'];
if (process.argv[4]) {
  urls.splice(1,0,pathToFileURL(process.argv[4]));
  order.splice(1,0,'prior');
}
const sha=value=>createHash('sha256').update(value).digest('hex');
const emit=value=>console.log(JSON.stringify(value));
emit({node:process.version,samples,sha256LF:urls.map(url=>sha(fs.readFileSync(url,'utf8').replaceAll('\r\n','\n'))),
  order,units:'ms',cold:'fresh module per sample, warm filesystem, imports excluded'});
let sequence=0;
const fresh=()=>Promise.all(urls.map(url=>import(url.href+'?instance='+(++sequence))));
const warm=await fresh();

// Untimed passes. Count raw record hashes separately from string hashes
// used for session lookup, review revisions and after-image verification.
function count(api,operation) {
  const {readSync}=fs, {parse}=JSON, {update}=Hash.prototype;
  const stats={reads:0,bytes:0,hashed:0,decoded:0,decodedBytes:0,stringHashBytes:0};
  fs.readSync=(...args)=>{
    const length=readSync(...args);
    stats.reads++;
    stats.bytes+=length;
    return length;
  };
  Hash.prototype.update=function(value,...args) {
    if (Buffer.isBuffer(value)) stats.hashed+=value.length;
    else stats.stringHashBytes+=Buffer.byteLength(value);
    return update.call(this,value,...args);
  };
  JSON.parse=(value,...args)=>{
    if (Buffer.isBuffer(value)) { stats.decoded++; stats.decodedBytes+=value.length; }
    return parse(value,...args);
  };
  syncBuiltinESMExports();
  try { operation(api); return stats; }
  finally {
    fs.readSync=readSync;
    Hash.prototype.update=update;
    JSON.parse=parse;
    syncBuiltinESMExports();
  }
}

async function pair(label,operation,{cold=false,reads,check,prepare,consume}={}) {
  const times=urls.map(()=>[]);
  let counters;
  for (let i=-1;i<samples;i++) {
    prepare?.();
    const versions=cold ? await fresh() : warm;
    const outputs=[];
    for (let j=0;j<versions.length;j++) {
      const v=(i+j+versions.length)%versions.length;
      const start=performance.now();
      const result=operation(versions[v]);
      const value=result instanceof Promise ? await result : result;
      const ms=performance.now()-start;
      outputs[v]=consume ? consume(value) : value;
      if (i>=0) times[v].push(Number(ms.toFixed(3)));
    }
    for (const value of outputs.slice(1)) assert.deepEqual(value,outputs[0],label);
    check?.(outputs[0]);
    if (i===-1 && !consume) {
      prepare?.();
      counters=(cold ? await fresh() : warm).map(api=>count(api,operation));
      for (const result of counters) {
        if (reads!==undefined) assert.equal(result.reads,reads,label);
        assert.equal(result.bytes,result.hashed,label);
        assert.equal(result.bytes,counters[0].bytes,label);
      }
    }
  }
  const p50=times.map(values=>values.toSorted((a,b)=>a-b)[samples>>1]);
  emit({label,cold,p50,times,counters});
}

async function run(base,lines) {
  const scope={home:join(base,'home'+lines),root:join(base,'work'+lines),sessionId:'synthetic'};
  fs.mkdirSync(scope.root);
  const file='rules.ts', path=join(scope.root,file);
  let before=Array.from({length:lines},(_,i)=>
    'export const rule'+String(i).padStart(5,'0')+' = (value) => value * 3;\n').join('');
  fs.writeFileSync(path,before);
  const ids=[];
  const root=join(scope.home,'pro','checkpoints');
  const recordPath=id=>join(root,fs.readdirSync(root)[0],id+'.json');
  for (let turn=1;turn<=32;turn++) {
    const {mode,version}=warm[0].fileIdentity(path);
    const after=before.replace(/value \* [0-9]+;/,'value * '+(turn+10)+';');
    fs.writeFileSync(path,after);
    const options={...scope,turn,review:true,changes:[{file,before,after,mode,beforeVersion:version}]};
    if (turn===32) {
      // Restore the same 31 records for each writer. Compare all fields
      // except the unique nonce and timestamp outside the timed interval.
      await pair('31 x '+Buffer.byteLength(after)+'B append',api=>api.saveCheckpoint(options),{
        consume:({id})=>{
          const path=recordPath(id);
          const {at,nonce,...saved}=JSON.parse(fs.readFileSync(path));
          fs.unlinkSync(path);
          assert.equal(saved.review.order,32);
          assert.equal(saved.review.prior,ids.at(-1));
          return saved;
        },
      });
    }
    const {id}=await warm[0].saveCheckpoint(options);
    ids.push(id);
    before=after;
    if (![1,8,32].includes(turn)) continue;
    const label=turn+' x '+Buffer.byteLength(after)+'B';
    const latest=api=>api.getReviewTurn(scope,turn);
    const catalog=api=>api.reviewCatalog(scope,[scope.sessionId]);
    for (const cold of turn===32 ? [true,false] : [false]) {
      await pair(label+' selected',latest,{cold,reads:turn,check:r=>assert.equal(r.changes[0].after,after)});
      await pair(label+' catalog',catalog,{cold,reads:turn,check:r=>assert.equal(r[0].turns.length,turn===1?1:turn+1)});
    }
    if (turn!==32) continue;
    await pair(label+' list',api=>api.listCheckpoints(scope),{reads:32});
    await pair(label+' direct',api=>api.getCheckpoint(scope,id),{reads:1});
    await pair(label+' combined',api=>api.getReviewTurn(scope,0),{reads:32});
    // A valid new member on every sample forces a catalog miss. Keep the
    // predecessor chain and check that the newest turn actually changes.
    const newest=recordPath(id);
    const next=JSON.parse(fs.readFileSync(newest));
    fs.renameSync(newest,newest+'.held');
    let changed;
    await pair(label+' new latest member',catalog,{
      reads:32,
      prepare(){
        if (changed) fs.unlinkSync(changed);
        next.turn++;
        const body=JSON.stringify(next);
        changed=recordPath(sha(body).slice(0,32));
        fs.writeFileSync(changed,body,{mode:0o600,flag:'wx'});
      },
      check:r=>assert.deepEqual(r[0].turns.slice(0,2).map(row=>row.turn),[0,next.turn]),
    });
    fs.unlinkSync(changed);
    fs.renameSync(newest+'.held',newest);
    const record=recordPath(ids[15]);
    fs.renameSync(record,record+'.held');
    await pair(label+' missing middle',catalog,{reads:31,check:r=>assert.equal(r[0].turns.length,31)});
    fs.renameSync(record+'.held',record);
    const original=fs.readFileSync(record);
    const replacement=Buffer.from(original);
    const offset=replacement.indexOf('rule00000');
    assert(offset>=0);
    replacement[offset]^=1;
    const stamp=fs.statSync(record).mtime;
    fs.writeFileSync(record,replacement);
    fs.utimesSync(record,stamp,stamp);
    const unavailable=r=>assert.deepEqual(r,[]);
    await pair(label+' same size corruption',catalog,{check:unavailable});
    fs.writeFileSync(record,original);
    fs.utimesSync(record,stamp,stamp);
    const broken=Buffer.from('{"version":');
    const malformed=recordPath(sha(broken).slice(0,32));
    fs.renameSync(record,record+'.held');
    fs.writeFileSync(malformed,broken,{mode:0o600,flag:'wx'});
    fs.utimesSync(malformed,stamp,stamp);
    await pair(label+' malformed JSON with matching id',catalog,{check:unavailable});
    fs.unlinkSync(malformed);
    fs.renameSync(record+'.held',record);
    await pair(label+' restored',catalog,{reads:32,check:r=>assert.equal(r[0].turns.length,33)});
  }
}

const base=fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'orbit-history-'));
try {
  for (const lines of [512,16384]) await run(base,lines);
} finally { fs.rmSync(base,{recursive:true,force:true}); }
