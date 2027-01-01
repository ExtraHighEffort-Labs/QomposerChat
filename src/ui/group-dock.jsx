import { groupRecipients, nextHandle } from '../group-handles.js';
import { GroupControls } from './group-controls.jsx';
import { Mention, Prose, addFile, dropFile, fileRange, readFile, tooLong } from './group-prose.jsx';
import { Modal } from './studio-projects.jsx';
import { Avatar, Glyph, Signal } from './studio-shared.jsx';
import { seatNumber } from './studio-floor.js';
import { compactModel } from './composer-model.js';
import { appearance } from './studio-state.js';
import {
  findModel,
  groupProblem,
  handleProblem,
  insertMention,
  memberInput,
  memberModel,
  mentionOptions,
  mentionQuery,
  rolePresets,
  roster,
} from './group-view.js';

const noMembers = [];
const textFiles = 'text/*,.md,.txt,.log,.json,.jsonl,.csv,.tsv,.yml,.yaml,.toml,.ini,.xml,.sql,.diff,.patch,' +
  '.js,.jsx,.ts,.tsx,.mjs,.css,.html,.py,.rs,.go,.java,.kt,.swift,.c,.h,.cpp,.cs,.rb,.php,.sh,.ps1';

// Opening a private chat unmounts the group. Keep each project's unsent
// message in memory only, and forget all of them at sign-out.
const drafts = new Map();
globalThis.window?.addEventListener?.('orbit:signout', () => drafts.clear());

// The same request object can arrive again after a remount. Apply it once.
const directed = new WeakSet();

// These rejections mean the group moved on. Load the current one so the
// message beside the control describes what the owner now sees.
export function groupAct(group) {
  return async (input) => {
    try {
      return await group.act(input);
    } catch (cause) {
      if (['stale', 'no_members', 'routing_changed'].includes(cause?.code)) reload(group);
      throw cause;
    }
  };
}

async function reload(group) {
  try {
    await group.refresh();
  } catch {
    /* The owner reports refresh failures through group.error. */
  }
}

// One request at a time per control. Posting never blocks Stop all.
export function useAction(act, fallback) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const lock = React.useRef(false),
    live = React.useRef(false);
  React.useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function run(input) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await act(input);
      return live.current;
    } catch (cause) {
      if (live.current) setError(groupProblem(cause, fallback));
      return false;
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  }
  return { run, busy, error, clear: () => setError('') };
}

function Portrait({ entry }) {
  return (
    <Avatar
      id={entry.member.sessionId}
      seat={entry.index < 0 ? undefined : seatNumber(entry.index)}
      state={entry.state}
    />
  );
}

function Time({ value }) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return null;
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
    </time>
  );
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// Link each answer to what asked for it. The result of a handoff keeps that
// handoff's hop, and a further handoff goes one deeper.
function origins(messages) {
  const bySeq = new Map(), handoffs = new Map(), found = new Map();
  for (const message of messages) {
    const { seq, root, kind, hop, handle, replyTo } = message;
    bySeq.set(seq, message);
    const sent = handoffs.get(root) ?? [];
    if (replyTo !== undefined) found.set(seq, bySeq.get(replyTo));
    else if (root && hop > 0 && handle) {
      const asked = kind === 'handoff' ? hop - 1 : hop;
      found.set(seq, sent.findLast((item) => item.hop === asked && item.handle !== handle &&
        item.mentions?.some((name) => name === 'all' || same(name, handle))));
    }
    if (kind === 'handoff' && root) handoffs.set(root, [...sent, message]);
  }
  return found;
}

function Message({ message, members, find, open, origin, jump, found, lead, modelOf }) {
  const { kind, seq, handle, sessionId } = message;
  const text = message.text ?? '';
  const from = sessionId ? find(sessionId) : null;
  const words = <Prose text={text} members={members} find={find} open={open} />;
  const shared = { className: 'qc-group-message', 'data-kind': kind, 'data-seq': seq,
    ...(found && { 'data-found': true, tabIndex: -1, onBlur: () => jump(null) }) };
  const sender = from ? (
    <Mention entry={from} open={open} sender />
  ) : (
    <b>{handle ? '@' + handle : 'Former agent'}</b>
  );
  if (kind === 'status')
    return (
      <li {...shared}>
        <span>
          {(from || handle) && <>{sender} </>}
          {text}
        </span>
        <Time value={message.time} />
      </li>
    );
  if (kind === 'user') {
    // Old posts recorded explicit mentions, but no implicit recipient.
    // Never infer a past destination from today's lead or roster.
    const targets = message.recipients ?? message.mentions ?? [];
    const names = targets.map(h => '@' + h).join(', ');
    return (
      <li {...shared}>
        <div className="qc-group-by">
          <b>You</b>
          {names && <div className="qc-group-destination">
            <Glyph name="arrow" /><span className="qc-group-sr">To </span>
            {targets.length > 3
              ? <details><summary>{targets.length} agents</summary>{names}</details>
              : names}
          </div>}
          <Time value={message.time} />
        </div>
        {words}
      </li>
    );
  }
  const handoff = kind === 'handoff';
  const targets = handoff ? (message.mentions ?? []) : [];
  const model = from && modelOf(from.member);
  const role = from?.member.role;
  return (
    <li {...shared} data-thread={message.hop > 0 || undefined}>
      {from ? <Portrait entry={from} /> : <Glyph name="agents" />}
      <div>
        {origin && (
          <button type="button" className="qc-group-reply" onClick={() => jump(origin.seq)}>
            <Glyph name="up" />
            <span>{origin.kind === 'handoff' ? 'From @' + origin.handle + '’s handoff'
              : 'Replying to “' + origin.text.slice(0, 120) + '”'}</span>
          </button>
        )}
        <div className="qc-group-by">
          {sender}
          {from && !handoff && from.member.sessionId === lead?.sessionId &&
            <span className="qc-group-crown" title="Project lead"><Glyph name="crown" /><span className="qc-group-sr">Project lead</span></span>}
          {from && !handoff && <span className="qc-group-badge" title={[role, model].filter(Boolean).join(' · ')}>
            {role && <span>{role} · </span>}{model === 'Default model' ? 'Default' : compactModel(model)}</span>}
          {handoff && (
            <>
              <span className="qc-group-handoff">
                <Glyph name="arrow" />
                handed off{targets.length > 0 && ' to'}
              </span>
              {targets.map((target) => (
                <Mention key={target} handle={target} entry={find(target, target)} open={open} />
              ))}
            </>
          )}
          <Time value={message.time} />
        </div>
        {handoff ? <details className="qc-group-note" open><summary>Handoff notes</summary>{words}</details> : words}
      </div>
    </li>
  );
}

// Follow new messages only while the reader is already at the end.
function Feed({ messages, members, find, open, lead, modelOf, sent, children }) {
  const ref = React.useRef(null),
    follow = React.useRef(true), filled = React.useRef(false);
  const [behind, setBehind] = React.useState(false);
  const [found, mark] = React.useState(null);
  const latest = messages.at(-1)?.seq;
  const sources = React.useMemo(() => origins(messages), [messages]);
  function bottom() {
    follow.current = true;
    setBehind(false);
    // The introduction reads from the top, even in a short pane.
    if (messages.length) ref.current.scrollTop = ref.current.scrollHeight;
  }
  React.useLayoutEffect(() => {
    filled.current = latest !== undefined;
    if (follow.current) bottom();
    else setBehind(true);
  }, [latest]);
  React.useLayoutEffect(bottom, [sent]);
  React.useLayoutEffect(()=>{
    const list=ref.current;
    const resize=new ResizeObserver(()=>{ if (follow.current && filled.current) list.scrollTop=list.scrollHeight; });
    resize.observe(list);
    return ()=>resize.disconnect();
  },[]);
  React.useLayoutEffect(() => {
    if (!found) return;
    const row = ref.current.querySelector('[data-seq="' + found.seq + '"]');
    follow.current = false;
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
  }, [found]);
  const jump = (seq) => mark(seq === null ? null : { seq });
  return (
    <div className="qc-group-history">
      <ol
        ref={ref}
        className="qc-group-feed"
        role="log"
        aria-label="Group messages"
        tabIndex={0}
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          // A hidden feed measures zero. That is not the reader scrolling.
          if (!clientHeight || !messages.length) return;
          follow.current = scrollHeight - scrollTop - clientHeight < 40;
          if (follow.current) setBehind(false);
        }}
      >
        {messages.map((message) => (
          <Message key={message.seq} message={message} members={members} find={find} open={open} lead={lead}
            modelOf={modelOf} origin={sources.get(message.seq)} found={found?.seq === message.seq}
            jump={jump} />
        ))}
        {!messages.length && <li className="qc-group-empty">{children}</li>}
      </ol>
      {behind && (
        <button type="button" className="qc-group-latest" onClick={bottom}>
          <Glyph name="down" />
          New messages
        </button>
      )}
    </div>
  );
}

// Real requests the group can act on. Each one fills the draft and waits.
function starters(count, canCreate) {
  const list = [
    { title: 'Plan the next step', text: 'Look through this project and suggest what we should do next. Don’t change any files yet.' },
    { title: 'Review recent changes', text: 'Review the uncommitted changes in this project and list anything that could break.' },
  ];
  if (count > 1) list.push({ title: 'Compare opinions',
    text: '@all What is the biggest risk you see in this project, and how would you check it? Keep it short.' });
  else if (canCreate) list.push({ title: 'Build a team',
    text: 'Create two teammates for this project, one for frontend and one for testing. Then ask them to introduce themselves here.' });
  return list;
}

function Welcome({ members, lead, prompts, pick, empty, add }) {
  return (
    <div className="qc-group-welcome">
      <h2>{members.length ? 'Start the group chat' : 'No agents here yet'}</h2>
      {members.length ? (
        <>
          <p>Messages go to the lead, @{lead.handle}. Start with @name to choose an agent or @all for everyone.</p>
          <ul aria-label="Message ideas">
            {prompts.map(({ title, text }) => (
              <li key={title}>
                <button type="button" className="qc-group-starter" onClick={() => pick(text)}>
                  <strong>{title}</strong>
                  <small>{text}</small>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p>{empty}</p>
          {add && (
            <button type="button" className="qc-primary" aria-haspopup="dialog" onClick={add}>
              <Glyph name="add" />
              Add agent
            </button>
          )}
        </>
      )}
    </div>
  );
}

// Who is busy, and who is waiting on the owner.
function Presence({ entries, open }) {
  const working = [], waiting = [];
  for (const entry of entries) {
    const { pose } = appearance(entry.state);
    if (pose === 0) working.push(entry);
    else if (pose === 1) waiting.push(entry);
  }
  if (!working.length && !waiting.length) return null;
  const minions = entries.reduce((sum, { row }) =>
    sum + (row?.minions ?? []).filter((child) => child.state === 'running').length, 0);
  const names = working.slice(0, 2).map((entry) => '@' + entry.member.handle);
  if (working.length > 2) names.push(working.length - 2 + ' more');
  return (
    <div className="qc-group-presence" role="group" aria-label="Group activity">
      {waiting.map((entry) => (
        <button type="button" key={entry.member.sessionId} data-qc-handle={entry.member.handle} onClick={() => open(entry)}>
          <Signal state={entry.state} />
          @{entry.member.handle} needs you
        </button>
      ))}
      {working.length > 0 && (
        <span>
          <Signal state="running" />
          {names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]}
          {working.length > 1 ? ' are working' : ' is working'}
          {minions > 0 && ' · ' + minions + (minions === 1 ? ' minion' : ' minions')}
        </span>
      )}
    </div>
  );
}

// Put one agent at the front of the message, where the host reads recipients.
// Agents already addressed there stay, and nobody is added twice.
function direct(draft, handle) {
  const list = /^(?:@[a-z][a-z0-9_-]*(?:[ \t]*,[ \t]*|[ \t]+|(?=\s)|$))*/i.exec(draft.trimStart())[0];
  const named = list.toLowerCase().match(/@[a-z0-9_-]+/g) ?? [];
  return named.includes('@all') || named.includes('@' + handle.toLowerCase()) ? draft
    : '@' + handle + ' ' + draft.replace(/^[ \t]+/, '');
}

// A slash opens the palette only as the first thing in a message. Paths such
// as /usr/bin match no action and are sent as ordinary text.
function slashQuery(text, caret) {
  const match = /^\s*\/([a-z]*)$/i.exec(text.slice(0, caret));
  return match && /^(?:\s|$)/.test(text.slice(caret))
    ? { end: caret, query: match[1].toLowerCase() } : null;
}

function Composer({ ctx, group, members, byId, modelOf, lead, draft, setDraft, files, setFiles, post, stop, sent,
  mention, api, prompts, actions, onDetails, permission }) {
  const input = React.useRef(null), picker = React.useRef(null),
    caretAfter = React.useRef(null), latest = React.useRef(draft), nonce = React.useRef(undefined);
  const listId = React.useId();
  const toId = React.useId();
  const route = React.useMemo(() => groupRecipients(draft, members, lead?.sessionId), [draft,members,lead]);
  // Typing should not hand the controls a new recipient list every time.
  const recipients = React.useMemo(() => route.targets,
    [members, route.targets.map(m => m.sessionId).join()]);
  const names = route.targets.map(m => '@' + m.handle).join(', ');
  const destination = route.unknown ? 'Unknown agent' : route.all ? '@all' : names;
  const { snapshot } = group;
  const long = tooLong(draft.trim());
  const disabled = !members.length || !draft.trim() || post.busy || !!group.pending || !!route.unknown || long;
  const [caret, setCaret] = React.useState(draft.length);
  const [active, highlight] = React.useState(0);
  const [dismissed, dismiss] = React.useState(true);
  const [problem, report] = React.useState('');
  const attached = files.filter((file) => fileRange(draft, file));
  const slash = dismissed ? null : slashQuery(draft, caret);
  const token = dismissed || slash ? null : mentionQuery(draft, caret);
  const choices = slash
    ? [
      { name: 'file', glyph: 'add', title: 'Add a text file', about: 'Insert it into your draft', run: () => picker.current.click() },
      members.length > 0 && { name: 'everyone', glyph: 'agents', title: 'Message everyone', about: 'Start with @all', text: '@all ' },
      ...actions,
    ].filter((item) => item && (item.name.startsWith(slash.query) ||
      item.title.toLowerCase().split(' ').some((word) => word.startsWith(slash.query))))
    : token ? mentionOptions(members, token.query, byId) : [];
  const index = Math.min(active, choices.length - 1);
  const option = (i) => listId + '-' + i;

  function settle() {
    if (caretAfter.current === null || !input.current) return;
    input.current.focus({ preventScroll: true });
    input.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  }
  function place(text, at) {
    caretAfter.current = at;
    setCaret(at);
    if (text === latest.current) settle();
    else {
      latest.current = text;
      setDraft(text);
      post.clear();
    }
  }
  React.useLayoutEffect(() => {
    latest.current = draft;
    // Browsers without field-sizing need the height measured by hand.
    const el = input.current;
    if (globalThis.CSS && !CSS.supports('field-sizing', 'content')) {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    }
    settle();
  }, [draft]);
  React.useLayoutEffect(() => {
    if (!mention || mention.nonce === nonce.current || directed.has(mention)) return;
    const member = members.find((item) => same(item.handle, mention.handle));
    if (!member) return;
    nonce.current = mention.nonce;
    directed.add(mention);
    const text = direct(latest.current, member.handle);
    dismiss(true);
    place(text, Math.min(caret + text.length - latest.current.length, text.length));
  }, [mention, members]);
  React.useLayoutEffect(() => {
    // A suggestion keeps anything already written.
    api.current = (text) => {
      const now = latest.current.trim();
      const next = now && !prompts.some((prompt) => prompt.text === now) ? text + '\n\n' + now : text;
      dismiss(true);
      place(next, text.length);
    };
  });
  React.useLayoutEffect(() => {
    if (choices.length) document.getElementById(option(index))?.scrollIntoView({ block: 'nearest' });
  }, [index, choices.length]);

  function choose(i) {
    const item = choices[i];
    highlight(0);
    dismiss(true);
    if (token) {
      const next = insertMention(draft, token, item.handle);
      place(next.text, next.caret);
      return;
    }
    const text = (item.text ?? '') + draft.slice(slash.end).trimStart();
    place(text, item.text?.length ?? 0);
    item.run?.();
  }
  // Show the suggestions for the word being typed, or start a new mention.
  function startMention() {
    highlight(0);
    if (token && choices.length) { dismiss(true); settle(); return; }
    dismiss(false);
    if (mentionQuery(draft, caret)) { place(draft, caret); return; }
    const before = draft.slice(0, caret), after = draft.slice(caret);
    const gap = before && !/\s$/.test(before) ? ' ' : '';
    place(before + gap + '@' + (/^[\w-]/.test(after) ? ' ' : '') + after, caret + gap.length + 1);
  }
  async function attach(event) {
    const field = event.currentTarget, file = field.files?.[0];
    if (!file) return;
    report('');
    const read = await readFile(file);
    field.value = '';
    if (!input.current) return;
    if (read.problem) { report(read.problem); return; }
    setFiles((now) => [...now.filter((item) => item.start !== read.file.start), read.file]);
    dismiss(true);
    place(addFile(latest.current, read.file), latest.current.trimEnd().length);
  }
  function remove(file) {
    const next = dropFile(draft, file);
    place(next, next.length);
  }
  async function submit(event) {
    event?.preventDefault();
    const text = draft.trim();
    if (disabled) return;
    // Keep anything typed while the message was on its way.
    if (await post.run({ action: 'post', text, ...(snapshot.routing && {routing: snapshot.routing}) })) {
      setDraft((now) => (now === draft ? '' : now));
      report('');
      sent();
    }
  }
  function keydown(e) {
    // Older Safari ends composition before the confirming Enter arrives.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (choices.length && !e.shiftKey) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        highlight((index + (e.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        choose(index);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss(true);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }
  // Pressing a composer button must not take focus from the draft first.
  const keep = (e) => e.preventDefault();
  return (
    <form className="qc-group-composer" aria-label="Group message" onSubmit={submit}>
      {choices.length > 0 && (
        <div className="qc-group-options" role="listbox" id={listId} aria-label={slash ? 'Quick actions' : 'Mention an agent'}>
          {choices.map(({ handle, member, name, glyph, title, about }, i) => (
            <div
              key={handle ?? name}
              id={option(i)}
              role="option"
              aria-selected={i === index}
              onMouseDown={keep}
              onClick={() => choose(i)}
            >
              {member ? (
                <Portrait entry={byId.get(member.sessionId)} />
              ) : (
                <Glyph name={glyph ?? 'agents'} />
              )}
              <strong>{title ?? '@' + handle}</strong>
              <small>{about ?? (member ? [...new Set([member.name, byId.get(member.sessionId).row?.chatTitle])]
                .filter(name => name && name !== handle)
                .concat(member.role, compactModel(modelOf(member)), appearance(byId.get(member.sessionId).state).label)
                .filter(Boolean).join(' · ')
                : 'Everyone in the group')}</small>
              {slash && <kbd aria-hidden="true">/{name}</kbd>}
            </div>
          ))}
        </div>
      )}
      <div className="qc-group-files" role="status">
        {attached.length > 0 && (
          <>
            {attached.map((file) => (
              <span key={file.start} className="qc-group-file">
                <b title={file.name}>{file.name}</b>
                <button type="button" aria-label={'Remove ' + file.name} title="Remove from draft"
                  onClick={() => remove(file)}>
                  <Glyph name="close" />
                </button>
              </span>
            ))}
            <p>Added to your draft as text you can edit. Sending shares it with this group’s agents and their model providers.</p>
          </>
        )}
      </div>
      {members.length > 0 && <span id={toId} className="qc-group-to" role="status"
        title={names} data-unknown={!!route.unknown}>To <b>{destination}</b></span>}
      <textarea
        ref={input}
        rows={1}
        name="group-message"
        aria-label="Message the group"
        aria-describedby={members.length ? toId : undefined}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={choices.length ? listId : undefined}
        aria-activedescendant={choices.length ? option(index) : undefined}
        placeholder="Message the group. Type @ or /"
        autoComplete="off"
        enterKeyHint="send"
        value={draft}
        onChange={(e) => {
          setDraft(e.currentTarget.value);
          setCaret(e.currentTarget.selectionStart);
          highlight(0);
          dismiss(false);
          post.clear();
          report('');
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={keydown}
        onBlur={() => dismiss(true)}
      />
      {(problem || long) && <p className="qc-group-notice" role="alert">
        {problem || 'This message is too long to send. Shorten it to about 16 KB.'}</p>}
      <div className="qc-group-controls">
        <input ref={picker} type="file" name="group-file" accept={textFiles} hidden onChange={attach} />
        <button type="button" className="qc-group-tool" aria-label="Add a text file to your draft"
          title="Add a text file, up to 8 KB" onMouseDown={keep} onClick={() => picker.current.click()}>
          <Glyph name="add" />
        </button>
        <button type="button" className="qc-group-tool" aria-label="Mention an agent" title="Mention an agent (@)"
          disabled={!members.length} onMouseDown={keep} onClick={startMention}>
          <span aria-hidden="true">@</span><span className="qc-group-wide">Mention</span>
        </button>
        <GroupControls ctx={ctx} group={group} permission={permission} recipients={recipients} onDetails={onDetails} />
        <div className="qc-group-submit">
          {snapshot.busy && (
            <button type="button" className="qc-group-stop" aria-label="Stop all" title="Stop all" disabled={stop.busy}
              onClick={() => stop.run({ action: 'stop' })}>
              <i aria-hidden="true" />
            </button>
          )}
          <button type="submit" className="qc-primary qc-group-send" aria-label="Send to group" title="Send (Enter)"
            aria-describedby={members.length ? toId : undefined} disabled={disabled}>
            <Glyph name="up" />
          </button>
        </div>
      </div>
      <span className="qc-group-sr" role="status">
        {choices.length ? choices.length + (choices.length === 1 ? ' suggestion' : ' suggestions') : ''}
      </span>
    </form>
  );
}

const modelKey = ({ provider, model }) => (model ? JSON.stringify([provider ?? null, model]) : '');

export function MemberForm({ member, members, models, act, close }) {
  const [draft, setDraft] = React.useState(() => {
    if (member)
      return {
        handle: member.handle,
        name: member.name ?? member.handle,
        role: member.role ?? '',
        provider: member.provider ?? null,
        model: member.model ?? null,
        effort: member.effort ?? null,
      };
    const handle = nextHandle(members.map((item) => item.handle));
    return { handle, name: handle, role: '', provider: null, model: null, effort: null };
  });
  // The display name follows the handle until someone gives it its own value.
  const [named, setNamed] = React.useState(!!member && member.name !== member.handle);
  const [touched, touch] = React.useState(false);
  const save = useAction(act, member ? 'Could not save this agent. Try again.' : 'Could not add this agent. Try again.');
  const id = React.useId();
  const first = React.useRef(null);
  // showModal runs in the child first and would leave focus on Close.
  React.useLayoutEffect(() => first.current.focus(), []);
  const problem = handleProblem(draft.handle, members, member?.sessionId);
  const shown = touched ? problem : '';
  const picked = findModel(models, draft);
  const efforts = picked?.efforts ?? [];
  function change(fields) {
    setDraft((now) => ({ ...now, ...fields }));
    save.clear();
  }
  async function submit(event) {
    event.preventDefault();
    touch(true);
    if (problem) {
      event.currentTarget.elements.handle.focus();
      return;
    }
    const input = memberInput(draft);
    const done = await save.run(
      member ? { action: 'update', sessionId: member.sessionId, ...input } : { action: 'add', ...input },
    );
    if (done) close();
  }
  return (
    <Modal title={member ? 'Edit @' + member.handle : 'Add agent'} close={close} busy={save.busy}>
      <form className="qc-group-form" onSubmit={submit} noValidate>
        <fieldset disabled={save.busy}>
          <div className="qc-group-pair">
            <label>
              Handle
              <span className="qc-group-handle">
                <span aria-hidden="true">@</span>
                <input
                  type="text"
                  name="handle"
                  ref={first}
                  required
                  maxLength={33}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={!!shown}
                  aria-describedby={shown ? id : undefined}
                  value={draft.handle}
                  onBlur={() => touch(true)}
                  onChange={(e) => {
                    const handle = e.currentTarget.value.replace(/^@/, '');
                    change(named ? { handle } : { handle, name: handle });
                  }}
                />
              </span>
            </label>
            <label>
              Name
              <input
                type="text"
                name="name"
                maxLength={64}
                autoComplete="off"
                value={draft.name}
                onChange={(e) => {
                  setNamed(true);
                  change({ name: e.currentTarget.value });
                }}
              />
            </label>
          </div>
          {shown && <p id={id} role="alert">{shown}</p>}
          <label>
            Specialty <small>Optional</small>
            <input
              type="text"
              name="role"
              maxLength={80}
              autoComplete="off"
              placeholder="What should this agent focus on?"
              value={draft.role}
              onChange={(e) => change({ role: e.currentTarget.value })}
            />
          </label>
          <div className="qc-group-presets" role="group" aria-label="Specialty shortcuts">
            {rolePresets.map((role) => (
              <button
                type="button"
                key={role}
                aria-pressed={draft.role === role}
                onClick={() => change({ role: draft.role === role ? '' : role })}
              >
                {role}
              </button>
            ))}
          </div>
          <div className="qc-group-pair">
            <label>
              Model
              <select
                name="model"
                value={modelKey(draft)}
                onChange={(e) => {
                  const next = models.find((item) => modelKey(item) === e.currentTarget.value);
                  change({
                    provider: next?.provider ?? null,
                    model: next?.model ?? null,
                    effort: next?.efforts?.includes(draft.effort) ? draft.effort : null,
                  });
                }}
              >
                <option value="">Default model</option>
                {draft.model && !picked && (
                  <option value={modelKey(draft)}>{draft.model} (unavailable)</option>
                )}
                {models.map((item) => (
                  <option key={modelKey(item)} value={modelKey(item)}>{item.label} · {item.provider}</option>
                ))}
              </select>
            </label>
            <label>
              Effort
              <select
                name="effort"
                disabled={!efforts.length}
                value={draft.effort ?? ''}
                onChange={(e) => change({ effort: e.currentTarget.value || null })}
              >
                <option value="">Default effort</option>
                {draft.effort && !efforts.includes(draft.effort) && (
                  <option value={draft.effort}>{draft.effort}</option>
                )}
                {efforts.map((effort) => (
                  <option key={effort} value={effort}>{effort[0].toUpperCase() + effort.slice(1)}</option>
                ))}
              </select>
            </label>
          </div>
        </fieldset>
        {save.error && <p role="alert">{save.error}</p>}
        <footer>
          <button type="button" disabled={save.busy} onClick={close}>Cancel</button>
          <button type="submit" className="qc-primary" disabled={save.busy}>
            {save.busy ? 'Saving…' : member ? 'Save changes' : 'Add agent'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

// The conversation only. The shell owns the top bar, roster, room and forms.
function Dock({ ctx, studio, items, group, enter, showAgents, home, canCreate, workspaceId,
  showMember, mention, onStudio, onDetails, permission }) {
  const { snapshot, pending, error } = group;
  const members = snapshot?.members ?? noMembers,
    models = snapshot?.models ?? noMembers,
    messages = snapshot?.messages ?? noMembers;
  const saved = drafts.get(workspaceId);
  const [draft, setDraft] = React.useState(saved?.draft ?? '');
  const [files, setFiles] = React.useState(saved?.files ?? noMembers);
  const [sent, setSent] = React.useState(0);
  React.useEffect(() => {
    if (draft) drafts.set(workspaceId, { draft, files });
    else drafts.delete(workspaceId);
  }, [workspaceId, draft, files]);
  const act = groupAct(group);
  const post = useAction(act, 'Could not send your message. Your draft is still here.');
  const stop = useAction(act, 'Could not stop the group. Try again.');
  const lead = members.find(m => m.sessionId === snapshot?.leadSessionId) ?? members[0];
  const entries = React.useMemo(() => roster(members, items), [members, items]);
  const byId = React.useMemo(() => new Map(entries.map(entry => [entry.member.sessionId, entry])), [entries]);
  // Keep these identities steady so typing never redraws the whole feed.
  const calls = React.useRef({});
  React.useLayoutEffect(() => { calls.current = { enter, showAgents, showMember }; });
  const open = React.useMemo(() => ({ row }) =>
    row?.canOpen ? calls.current.enter(row) : calls.current.showAgents(), []);
  // Session IDs are exact. A handle is only a fallback for older messages.
  const find = React.useMemo(() => (sessionId, handle) => byId.get(sessionId) ??
    (handle ? entries.find((entry) => same(entry.member.handle, handle)) : undefined), [byId, entries]);
  const modelOf = React.useMemo(() => (member) => {
    const native = studio.model(member.sessionId);
    return member.model || !native || native === 'Model unavailable' ? memberModel(models, member) : native;
  }, [studio, models, items]);
  const empty = items.length
    ? 'Group chat needs a Standard or Creator agent in this project folder.'
    : canCreate ? 'Add an agent to start a group conversation.' : 'There are no agents in this group.';
  const composer = React.useRef(null);
  const prompts = React.useMemo(() => starters(members.length, canCreate), [members.length, canCreate]);
  const addable = canCreate && !!showMember;
  const feed = React.useMemo(() => (
    <Feed messages={messages} members={members} find={find} open={open} lead={lead} modelOf={modelOf} sent={sent}>
      <Welcome members={members} lead={lead} prompts={prompts} empty={empty} pick={(text) => composer.current(text)}
        add={addable ? () => calls.current.showMember(null) : undefined} />
    </Feed>
  ), [messages, members, find, open, lead, modelOf, sent, prompts, empty, addable]);
  const actions = [
    addable && { name: 'agent', glyph: 'agents', title: 'Add agent', about: 'Set a handle, specialty and model', run: () => showMember(null) },
    { name: 'list', glyph: 'list', title: 'All agents', about: 'Including archived chats', run: showAgents },
    onStudio && { name: 'studio', glyph: 'room', title: 'Studio room', about: 'Expand the room', run: onStudio },
    onDetails && { name: 'details', glyph: 'panel', title: 'Group details', about: 'Show or hide', run: onDetails },
    snapshot?.busy && { name: 'stop', glyph: 'close', title: 'Stop all', about: 'End the group’s current work', run: () => stop.run({ action: 'stop' }) },
  ].filter(Boolean);
  return (
    <section className="qc-group" data-open="true" data-home={!!home} aria-label="Project group">
      {error ? (
        <p className="qc-group-notice" role="alert">
          {groupProblem(error, snapshot ? 'Live updates are paused.' : 'Could not load the group.')}{' '}
          <button type="button" disabled={pending} onClick={() => reload(group)}>Retry</button>
        </p>
      ) : null}
      <div className="qc-group-chat">
        {snapshot ? (
          <>
            {feed}
            {!members.length && messages.length > 0 && <p className="qc-group-empty" role="status">{empty}</p>}
            <Presence entries={entries} open={open} />
            {stop.error && <p className="qc-group-notice" role="alert">{stop.error}</p>}
            {post.error && <p className="qc-group-notice" role="alert">{post.error}</p>}
            <Composer ctx={ctx} group={group} members={members} byId={byId} modelOf={modelOf} lead={lead}
              draft={draft} setDraft={setDraft} files={files} setFiles={setFiles} post={post} stop={stop}
              sent={() => setSent((n) => n + 1)} mention={mention} api={composer} prompts={prompts} actions={actions} onDetails={onDetails} permission={permission} />
          </>
        ) : (
          !error && <p role="status">Loading messages…</p>
        )}
      </div>
    </section>
  );
}

// Drafts and unsent files belong to one project.
export function GroupDock(props) {
  return <Dock key={props.workspaceId} {...props} />;
}
