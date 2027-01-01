import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceFor, searchCallers } from '../src/intelligence/semantic.js';

const config = compilerOptions => JSON.stringify({ compilerOptions });
const implementation = 'export function value() { return 7; }';
const consumer = path => 'import { value as local } from "' + path + '";\nlocal();';

function virtual(t, sources, configs) {
  const catalog = {
    files: new Map(Object.keys(sources).map(file => [file, { hash: '1' }])),
    configs: configs && new Map(Object.entries(configs)),
    stats: { bytes: Buffer.byteLength(JSON.stringify(sources)) },
    text(file) {
      assert(Object.hasOwn(sources, file), 'read outside approved catalog');
      return sources[file];
    },
  };
  const service = catalog.semantic = serviceFor(catalog);
  t.after(() => service.dispose());
  const target = file => {
    const pos = sources[file].lastIndexOf('local()');
    const defs = service.getDefinitionAtPosition('/workspace/' + file, pos) ?? [];
    return defs.filter(d => d.fileName !== '/workspace/' + file).map(d => d.fileName);
  };
  return { target, catalog, service };
}

test('virtual paths follow exact, longest wildcard and baseUrl mappings across JS/TS and re-exports', t => {
  const sources = {
    'src/lib.ts': implementation,
    'src/gateway/index.ts': 'export { value } from "@/lib";',
    'src/group/lib.ts': implementation,
    'src/group/replaced.ts': implementation,
    'a.ts': consumer('@/group/replaced'),
    'b.js': consumer('@/group/lib'),
    'c.ts': consumer('gateway'),
    'd.ts': consumer('./src/lib'),
  };
  const { target, catalog } = virtual(t, sources, {
    'tsconfig.json': config({ baseUrl: './src', paths: {
      '@/*': ['*'], '@/group/*': ['./*'], '@/group/replaced': ['gateway'],
    } }),
  });
  for (const file of ['a.ts', 'b.js', 'c.ts', 'd.ts']) assert.deepEqual(target(file), ['/workspace/src/lib.ts']);
  const hit = { file: 'src/lib.ts', line: 1, column: 16, source: implementation };
  catalog.matches = () => [hit];
  catalog.verify = hits => assert.deepEqual(hits, [hit]);
  const evidence = searchCallers(catalog, { symbol: 'value', hits: [hit], visible: [] });
  assert.deepEqual(evidence.locations.map(l => l.file).sort(), ['a.ts', 'b.js', 'c.ts', 'd.ts']);
});

test('nearest config owns each importer, including a workspace-local sibling package', t => {
  const { target } = virtual(t, {
    'root/lib.ts': implementation,
    'packages/shared/src/lib.js': implementation,
    'packages/ui/src/view.ts': consumer('@/lib'),
    'packages/api/src/route.ts': consumer('@/lib'),
    'other.ts': consumer('@/lib'),
  }, {
    'tsconfig.json': config({ paths: { '@/*': ['./root/*'] } }),
    'packages/ui/tsconfig.json': config({ paths: { '@/*': ['../shared/src/*'] } }),
    'packages/api/tsconfig.json': '{}',
  });
  assert.deepEqual(target('packages/ui/src/view.ts'), ['/workspace/packages/shared/src/lib.js']);
  assert.deepEqual(target('packages/api/src/route.ts'), []);
  assert.deepEqual(target('other.ts'), ['/workspace/root/lib.ts']);
});

test('invalid, unsupported and ambiguous scopes cannot inherit aliases or escape the catalog', t => {
  const paths = { '@/*': ['./src/*'] };
  const invalid = [
    null, '{', '/* comment */' + config({ paths }), ' '.repeat(65536) + config({ paths }),
    JSON.stringify({ extends: '../tsconfig.json', compilerOptions: { paths } }),
    config({ paths, plugins: [{ name: 'ignored' }] }),
    config({ paths, baseUrl: '/workspace' }), config({ paths, baseUrl: 'C:\\work' }),
    config({ paths, baseUrl: '../../workspace' }),
    config({ paths: { '@/*': ['../src/*', './src/*'] } }),
    config({ paths: { '@/*': ['./src/*'], '@/*b': ['./src/*b'] } }),
    '{"compilerOptions":{"paths":{"@/*":["../src/*"],"@/*":["./src/*"]}}}',
    config({ paths: { '@/*': ['file:///src/*'] } }),
    config({ paths: { '@/*': ['../missing/*'] } }),
  ];
  const sources = { 'src/lib.ts': implementation };
  const configs = { 'tsconfig.json': config({ paths }) };
  for (const [i, raw] of invalid.entries()) {
    configs[i + '/tsconfig.json'] = raw;
    sources[i + '/src/lib.ts'] = implementation;
    sources[i + '/app.ts'] = consumer('@/lib');
  }
  const { target, service } = virtual(t, sources, configs);
  for (const i of invalid.keys()) assert.deepEqual(target(i + '/app.ts'), [], 'case ' + i);
  const files = service.getProgram().getSourceFiles().map(f => f.fileName).sort();
  assert.deepEqual(files, Object.keys(sources).map(f => '/workspace/' + f).sort());
});

test('without approved config data, only ordinary local imports resolve', t => {
  const { target } = virtual(t, {
    'src/lib.ts': implementation, 'a.ts': consumer('@/lib'), 'b.ts': consumer('./src/lib'),
  });
  assert.deepEqual(target('a.ts'), []);
  assert.deepEqual(target('b.ts'), ['/workspace/src/lib.ts']);
});
