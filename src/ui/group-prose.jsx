import { groupWords } from './group-view.js';

// Agents write Markdown. Only the shapes below become elements. Everything
// else stays text, and links still come from groupWords alone.
const fence = /^[ \t]*(`{3,}|~{3,})[ \t]*([^`]*)$/;
const rule = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const heading = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*$/;
const quote = /^ {0,3}>[ \t]?(.*)$/;
const bullet = /^([ \t]*)([-*+•]|\d{1,3}[.)])[ \t]+(?:\[([ xX])\][ \t]+)?(\S.*)$/;
const width = (space) => space.replaceAll('\t', '    ').length;

export function proseBlocks(text) {
  const lines = text.split('\n'), blocks = [];
  let open = null;
  const add = (block) => { blocks.push(block); return block; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let match = fence.exec(line);
    if (match) {
      const [, mark, label] = match, pad = /^[ \t]*/.exec(line)[0].length;
      const close = new RegExp('^[ \\t]*' + mark[0] + '{' + mark.length + ',}[ \\t]*$');
      const body = [];
      while (++i < lines.length && !close.test(lines[i]))
        body.push(lines[i].slice(Math.min(pad, /^[ \t]*/.exec(lines[i])[0].length)));
      add({ kind: 'code', label: label.trim().slice(0, 80), text: body.join('\n') });
      open = null;
      continue;
    }
    if (!line.trim()) {
      // A blank line between two items does not end their list.
      if (open?.kind !== 'list') open = null;
      continue;
    }
    if (rule.test(line)) { add({ kind: 'rule' }); open = null; continue; }
    if ((match = bullet.exec(line))) {
      const [, space, mark, task, words] = match;
      if (open?.kind !== 'list') open = add({ kind: 'list', items: [], levels: [] });
      const indent = width(space), { levels } = open;
      while (levels.length && indent < levels.at(-1)) levels.pop();
      if (!levels.length || indent > levels.at(-1) + 1) levels.push(indent);
      open.items.push({ text: words, depth: Math.min(levels.length - 1, 3),
        mark: task ? (task === ' ' ? 'todo' : 'done') : /\d/.test(mark) ? mark : '' });
      continue;
    }
    if (open?.kind === 'list' && /^[ \t]{2}/.test(line)) {
      open.items.at(-1).text += '\n' + line.trim();
      continue;
    }
    if ((match = heading.exec(line))) { add({ kind: 'heading', text: match[1] }); open = null; continue; }
    const kind = (match = quote.exec(line)) ? 'quote' : 'text';
    const words = match ? match[1] : line;
    if (open?.kind === kind) open.text += '\n' + words;
    else open = add({ kind, text: words });
  }
  return blocks;
}

// Shorten whole blocks, so a long post never ends inside an open code fence.
function clip(blocks, left) {
  const shown = [];
  for (const block of blocks) {
    if (left <= 0) break;
    if (block.kind === 'list') {
      const items = [];
      for (const item of block.items) {
        if (left <= 0) break;
        items.push({ ...item, limit: left });
        left -= item.text.length;
      }
      shown.push({ ...block, items });
    } else {
      shown.push({ ...block, limit: left });
      left -= block.text?.length ?? 0;
    }
  }
  return shown;
}

// The first branch skips links, whose label may quote code.
const quoted = /\[[^\[\]\r\n]{1,512}\]\(https?:\/\/\S*\)|(`+)(?!`)(.*?[^`])\1(?!`)/giu;
const styles = new RegExp([
  /(?<![A-Za-z0-9*\\])\*\*(?=[^\s*])([\s\S]{0,2000}?[^\s*])\*\*(?![A-Za-z0-9*])/,
  /(?<![A-Za-z0-9*\\])\*(?=[\p{L}\p{N}"'“(\uFFFC])([^*\n]{0,2000}?[\p{L}\p{N}.,!?…)"'”\uFFFC])\*(?![A-Za-z0-9*])/u,
  /~~(?=[^\s~])([^~\n]{0,2000}?[^\s~])~~/,
].map((pattern) => pattern.source).join('|'), 'gu');

// Links, mentions and code are settled first. They stand in as one character
// while bold and italic are matched around them, so styling cannot alter them.
function styled(flat, start, slots) {
  const out = [];
  let last = 0;
  function plain(end) {
    let from = last;
    for (let i = from; i < end; i++) {
      const slot = flat[i] === '\uFFFC' && slots.get(start + i);
      if (!slot) continue;
      if (i > from) out.push(flat.slice(from, i));
      out.push(slot);
      from = i + 1;
    }
    if (end > from) out.push(flat.slice(from, end));
  }
  for (const match of flat.matchAll(styles)) {
    const [whole, bold, italic, struck] = match;
    plain(match.index);
    out.push({ tag: bold ? 'strong' : italic ? 'em' : 's',
      parts: styled(bold ?? italic ?? struck, start + match.index + (italic ? 1 : 2), slots) });
    last = match.index + whole.length;
  }
  plain(flat.length);
  return out;
}

export function proseInline(text, members, limit = text.length) {
  const slots = new Map();
  let flat = '', last = 0;
  function put(part) {
    if (typeof part === 'string') { flat += part; return; }
    slots.set(flat.length, part);
    flat += '\uFFFC';
  }
  function words(end) {
    if (end > last && limit > last)
      groupWords(text.slice(last, end), members, Math.min(end, limit) - last).forEach(put);
  }
  for (const match of text.matchAll(quoted)) {
    if (match.index >= limit) break;
    // A web address in backticks stays a link.
    if (!match[1] || /^https?:\/\/\S+$/i.test(match[2])) continue;
    words(match.index);
    put({ code: match[2].replace(/^ (.*\S.*) $/, '$1').slice(0, limit - match.index) });
    last = match.index + match[0].length;
  }
  words(text.length);
  return styled(flat, 0, slots);
}

export function Mention({ handle, entry, open, sender = false }) {
  const className = 'qc-group-mention' + (sender ? ' qc-group-sender' : '');
  return entry ? (
    <button type="button" className={className} title={'Open chat with @' + entry.member.handle}
      onClick={() => open(entry)}>
      @{entry.member.handle}
    </button>
  ) : (
    <b className={className}>@{handle}</b>
  );
}

function Code({ text, label, limit = text.length }) {
  const body = React.useRef(null);
  const [note, tell] = React.useState('');
  const cut = text.length > limit;
  React.useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => tell(''), 2400);
    return () => clearTimeout(timer);
  }, [note]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      tell('Copied');
    } catch {
      // Browsers withhold the clipboard on plain HTTP. Select the code
      // instead, but never pass off a shortened block as the whole thing.
      if (!cut && body.current) window.getSelection()?.selectAllChildren(body.current);
      tell(cut ? 'Show more first' : 'Selected, copy it now');
    }
  }
  return (
    <figure className="qc-group-code">
      <figcaption>
        <span>{label || 'Code'}</span>
        <button type="button" aria-label={'Copy ' + (label || 'code')} onClick={copy}>{note || 'Copy'}</button>
        <span className="qc-group-sr" role="status">{note}</span>
      </figcaption>
      <pre tabIndex={0} role="group" aria-label={label || 'Code'}><code ref={body}>{cut ? text.slice(0, limit) + '…' : text}</code></pre>
    </figure>
  );
}

export function Prose({ text, members, find, open, length = 700 }) {
  const [full, expand] = React.useState(false);
  const long = text.length > length + 80;
  const blocks = React.useMemo(() => proseBlocks(text), [text]);
  const body = React.useMemo(() => {
    const draw = (parts) => parts.map((part, i) => {
      if (typeof part === 'string') return part;
      if (part.tag) return React.createElement(part.tag, { key: i }, draw(part.parts));
      if (part.code !== undefined) return <code key={i}>{part.code}</code>;
      if (part.href) return <a key={i} className="qc-group-link" href={part.href} title={part.href}
        target="_blank" rel="noopener noreferrer">{part.label}</a>;
      return <Mention key={i} handle={part.handle} entry={part.member && find(part.member.sessionId)} open={open} />;
    });
    const words = (item) => draw(proseInline(item.text, members, Math.min(item.limit ?? Infinity, item.text.length)));
    return (long && !full ? clip(blocks, length) : blocks).map((block, i) => {
      if (block.kind === 'code') return <Code key={i} {...block} />;
      if (block.kind === 'rule') return <hr key={i} />;
      if (block.kind === 'quote') return <blockquote key={i}>{words(block)}</blockquote>;
      // A message is not a page section, so its headings are only bold text.
      if (block.kind !== 'list') return <p key={i} data-heading={block.kind === 'heading' || undefined}>{words(block)}</p>;
      return (
        <ul key={i} role="list">
          {block.items.map((item, j) => (
            <li key={j} data-depth={item.depth || undefined}>
              {item.mark === 'done' || item.mark === 'todo'
                ? <span className="qc-group-task" data-done={item.mark === 'done'}>
                  <span className="qc-group-sr">{item.mark === 'done' ? 'Done: ' : 'To do: '}</span></span>
                : <span className="qc-group-mark" aria-hidden={!item.mark || undefined}>{item.mark || '•'}</span>}
              <span>{words(item)}</span>
            </li>
          ))}
        </ul>
      );
    });
  }, [blocks, members, find, open, long, full, length]);
  return (
    <div className="qc-group-prose">
      {body}
      {long && (
        <button type="button" className="qc-group-more" aria-expanded={full} onClick={() => expand(!full)}>
          {full ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

// The host accepts text only. A chosen file becomes a visible fenced block in
// the draft, and nothing is read until the owner picks it.
export const fileLimit = 8192;

export async function readFile(file) {
  const name = Array.from(file.name.replace(/[\p{Cc}\p{Cf}`]/gu, '').trim()).slice(-80).join('') || 'Attached text';
  if (file.size > fileLimit) return { problem: name + ' is over 8 KB. Paste the part you need instead.' };
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).replace(/\r\n?/g, '\n');
  } catch (error) {
    return { problem: error instanceof TypeError ? name + ' is not plain text, so it can’t be added.'
      : name + ' could not be read. Choose it again.' };
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return { problem: name + ' is not plain text, so it can’t be added.' };
  if (!text.trim()) return { problem: name + ' is empty.' };
  let ticks = 3;
  for (const [run] of text.matchAll(/`{3,}/g)) ticks = Math.max(ticks, run.length + 1);
  const mark = '`'.repeat(ticks), start = mark + name + '\n';
  return { file: { name, size: file.size, mark, start, block: start + text.replace(/\n+$/, '') + '\n' + mark } };
}

// The draft is the only source of truth. Editing the fence away detaches it.
export function fileRange(draft, { start, mark }) {
  const from = draft.indexOf(start);
  if (from < 0) return null;
  const end = draft.indexOf('\n' + mark, from + start.length - 1);
  return end < 0 ? null : [from, end + 1 + mark.length];
}

// Files go after the message. Putting one first would push a leading @name
// out of the address position and change who receives the post.
export function addFile(draft, file) {
  const range = fileRange(draft, file);
  if (range) return draft.slice(0, range[0]) + file.block + draft.slice(range[1]);
  return draft.trimEnd() + '\n\n' + file.block + '\n';
}

export function dropFile(draft, file) {
  const range = fileRange(draft, file);
  if (!range) return draft;
  const before = draft.slice(0, range[0]).trimEnd(), after = draft.slice(range[1]).trim();
  return before && after ? before + '\n\n' + after : before || after;
}

// Match the host's two limits: message bytes and the encoded request.
export function tooLong(text) {
  if (text.length < 4000) return false;
  const bytes = (value) => new TextEncoder().encode(value).length;
  return bytes(text) > 16384 || bytes(JSON.stringify(text)) > 24576 - 640;
}
