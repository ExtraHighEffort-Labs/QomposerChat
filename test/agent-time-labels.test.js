import assert from 'node:assert/strict';
import test from 'node:test';
import { now, previousTimeLabel, timestamps } from '../bench/agent-time-labels.js';
import { timeLabel } from '../src/ui/sessions.js';

test('invalid, future and relative labels keep the original minute, hour and day boundaries', () => {
  const formats = {};
  const values = [undefined,null,false,'123',1n,NaN,Infinity,-Infinity,-1,0,Number.MAX_VALUE,
    now+1,now,now-59999,now-60000,now-3599999,now-3600000,now-86399999,now-86400000,1,0.5];
  for (const value of values) {
    assert.equal(timeLabel(value,now,formats),previousTimeLabel(value,now));
    assert.equal(timeLabel(value,now),previousTimeLabel(value,now));
  }
  assert.equal(timeLabel(now-60000,now+60000,formats),'2m');
});

test('finite dates outside the Date range keep the original fallback when treated as historical', () => {
  const formats = {};
  const limit = 8640000000000000;
  for (const value of [limit,limit+1,Number.MAX_VALUE]) {
    assert.equal(timeLabel(value,Infinity,formats),previousTimeLabel(value,Infinity));
  }
});

test('historical rows format numeric timestamps without allocating a Date per row', t => {
  const midnight = Date.UTC(2026,0,1);
  const values = [0.5,1,midnight-0.5,midnight,midnight+0.5,8640000000000000];
  const expected = values.map(v => previousTimeLabel(v,Infinity));
  const dates = t.mock.method(globalThis,'Date');
  const formats = {};
  assert.deepEqual(values.map(v => timeLabel(v,Infinity,formats)),expected);
  assert.equal(dates.mock.callCount(),0);
});

test('small and large lists match every old label and use at most one formatter per render', t => {
  const constructors = t.mock.method(Intl,'DateTimeFormat');
  for (const size of [10,20000]) {
    for (const mixed of [false,true]) {
      const formats = {};
      const before = constructors.mock.callCount();
      for (const value of timestamps(size,mixed)) {
        assert.equal(timeLabel(value,now,formats),previousTimeLabel(value,now));
      }
      assert.equal(constructors.mock.callCount()-before,mixed ? 1 : 0);
    }
  }
});

test('a new render uses the current locale, including month order and numeral system', t => {
  const Native = Intl.DateTimeFormat;
  let current;
  // Supply different defaults while still exercising the runtime's real ICU formatter.
  t.mock.method(Intl,'DateTimeFormat',function(locale,options) {
    assert.equal(locale,undefined);
    return new Native(current,options);
  });
  const labels = new Set();
  for (current of ['en-US','ja-JP','ar-EG']) {
    const formats = {};
    for (const value of [Date.UTC(2024,1,29,12),Date.UTC(2026,10,15,12)]) {
      const label = timeLabel(value,now,formats);
      assert.equal(label,new Date(value).toLocaleDateString(current,{ month:'short', day:'numeric' }));
      labels.add(label);
    }
  }
  assert.equal(labels.size,6);
});

test('a new render follows the local zone at midnight and across both DST changes', t => {
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const values = [
    Date.UTC(2026,2,8,4,59),Date.UTC(2026,2,8,5),Date.UTC(2026,2,8,6,59),Date.UTC(2026,2,8,7),
    Date.UTC(2026,10,1,3,59),Date.UTC(2026,10,1,4),Date.UTC(2026,10,1,5,59),Date.UTC(2026,10,1,6),
  ];
  const labels = ['UTC','America/New_York','Asia/Tokyo'].map(zone => {
    process.env.TZ = zone;
    const formats = {};
    const actual = values.map(v => timeLabel(v,now,formats));
    assert.deepEqual(actual,values.map(v => previousTimeLabel(v,now)));
    return actual;
  });
  assert.notDeepEqual(labels[0],labels[1]);
  assert.notDeepEqual(labels[1],labels[2]);
});
