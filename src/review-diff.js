import { createHash } from 'node:crypto';
import { structuredPatch } from 'diff';

// Match the checkpoint file and byte limits. Also bound the number of rows
// and the work spent looking for a line alignment across the entire review.
const maxFiles = 16;
const maxBytes = 2 * 1024 * 1024;
const maxLines = 40_000;
const maxLineLength = 64 * 1024;
const maxEdits = 1024;
const invalid = () => { throw Error('Invalid review change'); };
const tooLarge = () => { throw Error('Review diff exceeds limits'); };
const badSelection = () => { throw Error('Invalid or stale hunk selection'); };

function limits() {
  return { bytes: 0, lines: 0, deadline: performance.now() + 250 };
}

// The final offset is a sentinel, not an extra line after a trailing LF.
function offsets(text, budget) {
  const starts = [0];
  if (text === null) return starts;
  if (typeof text !== 'string') invalid();
  if (text.length > maxBytes) tooLarge();
  budget.bytes += Buffer.byteLength(text);
  if (budget.bytes > maxBytes) tooLarge();
  if (!text.isWellFormed() || text.includes('\0')) invalid();
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf('\n', start) + 1 || text.length;
    if (++budget.lines > maxLines || end - start > maxLineLength) tooLarge();
    starts.push(end);
    start = end;
  }
  return starts;
}

function range(start, count) {
  return `${count ? start : start - 1},${count}`;
}

function compare(change, budget) {
  const { file, before, after } = change ?? {};
  if (typeof file !== 'string' || !file || file.length > 1024 || !file.isWellFormed() ||
      /\p{Cc}/u.test(file)) invalid();
  const oldOffsets = offsets(before, budget);
  const newOffsets = offsets(after, budget);
  if (before === after) invalid();
  const timeout = Math.ceil(budget.deadline - performance.now());
  if (timeout <= 0) tooLarge();
  const patch = structuredPatch(file, file, before ?? '', after ?? '', undefined, undefined, {
    // A one-sided change is linear and needs no alignment search.
    context: 3, maxEditLength: before && after ? maxEdits : maxLines, timeout,
  });
  if (!patch) tooLarge();
  if (!patch.hunks.length) {
    // Creating or deleting an empty file still needs a selectable hunk.
    if (before !== null && after !== null) invalid();
    patch.hunks.push({ oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines: [] });
  }
  const revision = createHash('sha256').update(JSON.stringify([file, before, after]));
  const hunks = patch.hunks.map(hunk => {
    const { oldStart, oldLines, newStart, newLines } = hunk;
    const header = `@@ -${range(oldStart, oldLines)} +${range(newStart, newLines)} @@`;
    const id = revision.copy().update(header).digest('hex').slice(0, 32);
    return { ...hunk, header, id };
  });
  return { file, before, after, oldOffsets, newOffsets, hunks };
}

export function reviewDiff(changes) {
  if (!Array.isArray(changes) || changes.length > maxFiles) invalid();
  const budget = limits();
  const seen = new Set();
  const result = { added: 0, removed: 0, files: [] };
  for (const change of changes) {
    const { file, before, after, hunks } = compare(change, budget);
    const name = file.normalize().toUpperCase();
    if (seen.has(name)) invalid();
    seen.add(name);
    const kind = before === null ? 'added' : after === null ? 'deleted' : 'modified';
    const rows = hunks.map(({ id, header, oldStart, newStart, lines }) => {
      const output = [];
      for (const [i, line] of lines.entries()) {
        if (line[0] === '\\') continue; // Unified diff's missing-final-newline marker.
        const type = line[0] === '+' ? 'add' : line[0] === '-' ? 'remove' : 'context';
        if (type === 'add') result.added++;
        if (type === 'remove') result.removed++;
        const missing = lines[i + 1]?.[0] === '\\';
        const crlf = line.endsWith('\r') && !missing;
        output.push({ type, old: type === 'add' ? null : oldStart++,
          new: type === 'remove' ? null : newStart++, text: line.slice(1, crlf ? -1 : undefined),
          ...(type!=='context' && {ending:missing ? 'No final newline' : crlf ? 'CRLF' : 'LF'}) });
      }
      // Keep ordinary rows quiet. Surface mixed endings and missing final
      // newlines in both the review and its inverse preview.
      const endings = new Set(output.map(row=>row.ending).filter(Boolean));
      if (endings.size===1 && !endings.has('No final newline'))
        for (const row of output) delete row.ending;
      return { id, header, lines: output };
    });
    result.files.push({ file, kind, hunks: rows });
  }
  return result;
}

export function undoHunks(change, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > maxEdits) badSelection();
  const selected = new Set();
  for (const id of ids) {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || selected.has(id)) badSelection();
    selected.add(id);
  }
  const { before, after, oldOffsets, newOffsets, hunks } = compare(change, limits());
  const matches = hunks.filter(hunk => selected.has(hunk.id));
  if (matches.length !== selected.size) badSelection();
  if (matches.length === hunks.length || before === null || after === null) return before;

  // Copy exact, non-overlapping source ranges in file order. Rendered rows
  // omit line terminators and must never be used to reconstruct the text.
  const parts = [];
  let cursor = 0;
  for (const { oldStart, oldLines, newStart, newLines } of matches) {
    parts.push(after.slice(cursor, newOffsets[newStart - 1]),
      before.slice(oldOffsets[oldStart - 1], oldOffsets[oldStart - 1 + oldLines]));
    cursor = newOffsets[newStart - 1 + newLines];
  }
  parts.push(after.slice(cursor));
  return parts.join('');
}
