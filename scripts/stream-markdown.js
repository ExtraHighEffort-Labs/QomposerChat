import { createHash } from 'node:crypto';

// Embedded in the pinned primitives bundle. Keep this function self-contained.
// The native parser already checks append-only input, resets on replacement,
// handles open fences and freezes all but the last two top-level blocks.
function orbitStreamBlocks(parser, source, base, previousText) {
  const full = () => parser.parse(source).children;
  const tail = parser.cached?.tail;
  const block = tail?.at(-1);
  const node = block?.node;
  if (!previousText || (node?.type !== 'list' && node?.type !== 'table')) return full();

  // A freeze on the preceding update moved the origin of relative positions.
  // A definition anywhere in this slice could also change earlier inline
  // references. Let the original parser see those together, including footnotes.
  const rows = node.children;
  if (rows.length < 4 || block.key !== base + node.position.start.offset ||
      source.includes(']:') || source.includes('\uFEFF')) return full();

  // Keep a complete sibling before the last (possibly partial) one. Only
  // splice at a parser-confirmed, unindented, gap-free line boundary. A list
  // item marker in the middle of a continuation isn't such a boundary.
  const table = node.type === 'table';
  const cut = rows.length - 2;
  const row = rows[cut];
  const start = row.position.start;
  if (start.column !== 1 || rows[cut-1].position.end.line + 1 !== start.line ||
      row.position.end.line !== start.line || rows[cut+1].position.start.line !== start.line + 1)
    return full();
  if (table) {
    if (node.position.start.column !== 1 || rows[1].position.start.column !== 1) return full();
  } else if (node.spread || row.children.length !== 1 || row.children[0].type !== 'paragraph') {
    return full();
  }

  // Each retained table row could keep a copy of the header and delimiter.
  // Budget those two lines against two average completed body rows, independent
  // of how much of the last row has arrived. Lists need no synthetic header.
  const bodyStart = table ? rows[1].position.start.offset : node.position.start.offset;
  const headerLength = bodyStart - node.position.start.offset;
  if (table && headerLength * (cut - 1) > 2 * (start.offset - bodyStart)) return full();

  // Copy at most 4096 UTF-16 units and only when we skip at least as much
  // input as we copy. This bounds both a long list item and a large paste.
  const length = headerLength + (source.length - start.offset);
  if (length > 4096 || length * 2 > source.length) return full();
  const header = source.slice(node.position.start.offset, bodyStart);
  const suffix = header + source.slice(start.offset);
  // Rebuild the parser input so a V8 sliced string inside a cached row can't
  // pin the entire historical reply. Preserve even lone surrogate code units.
  const units = new Array(length);
  for (let i = 0; i < length; i++) units[i] = suffix.charCodeAt(i);
  const parsed = parser.parse(String.fromCharCode(...units)).children;
  const part = parsed[0];
  if (parsed.length !== 1 || part.type !== node.type || part.spread) return full();
  const added = table ? part.children.slice(1) : part.children;
  const first = added[0]?.position.start;
  if (!first || first.offset !== headerLength || first.column !== 1) return full();

  // Adjust only new nodes. Earlier snapshots and their keys must stay intact.
  const lines = start.line - first.line;
  const chars = start.offset - first.offset;
  const shift = p => ({ ...p, line: p.line + lines, offset: p.offset + chars });
  function rebase(child) {
    if (child.position) child.position = { start: shift(child.position.start), end: shift(child.position.end) };
    child.children?.forEach(rebase);
  }
  added.forEach(rebase);
  const result = tail.map(entry => entry.node);
  result[result.length-1] = {
    ...node,
    children: rows.slice(0, cut).concat(added),
    position: { start: node.position.start, end: shift(part.position.end) },
  };
  return result;
}

// brandRuntime validates the complete upstream file against brand-inputs.json.
// Pin the parser itself too, so isolated replays can use the same transform
// against a previously branded bundle without weakening the build check.
export function patchMarkdown(source) {
  const start = source.indexOf('var IncrementalMarkdownParser=class');
  const end = source.indexOf('function recoverLocalImages(', start);
  const parser = source.slice(start, end);
  const anchor = 'const blocks=this.parse(text.slice(base)).children;';
  if (start < 0 || end <= start || parser.split(anchor).length !== 2 ||
      createHash('sha256').update(parser).digest('hex') !==
      'f3a8b0a314ad1f46986d27c24ddd8889e3be7c9811b8f5349411f759fa5160fd')
    throw Error('Unrecognized upstream streaming Markdown parser');
  const helper = orbitStreamBlocks.toString().replaceAll('\r\n', '\n');
  const patched = parser.replace(anchor, 'const blocks=orbitStreamBlocks(this,text.slice(base),base,previousText);');
  return source.slice(0, start) + helper + '\n' + patched + source.slice(end);
}
