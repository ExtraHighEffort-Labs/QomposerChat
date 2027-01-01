import { branchesEnabled, branchTurns, createBranches, ordinaryChat } from './branches.js';

function Tree({item, current, parent, open, depth=0}) {
  const here = item.id === current;
  const text = <>
    <bdi>{item.title}</bdi>
    <span>{here ? 'Current' : item.id === parent ? 'Back to parent' : 'Open'}</span>
  </>;
  return <li>
    {here ? <div aria-current="page">{text}</div> :
      <button type="button" onClick={() => open(item.id)}>{text}</button>}
    {item.children.length > 0 && <ul className={depth >= 5 ? 'ob-deep' : undefined}>
      {item.children.map(child => <Tree key={child.id} item={child} current={current}
        parent={parent} open={open} depth={depth+1}/>)}
    </ul>}
  </li>;
}

function Summary({turns}) {
  const id = React.useId(), field = React.useRef(null);
  const [text, setText] = React.useState(''), [feedback, setFeedback] = React.useState('');
  const [reply, setReply] = React.useState('');
  const excerpts = turns.filter(item => item.response);
  const chosen = excerpts.find(item => String(item.seq) === reply);
  const next = chosen && (text ? text+'\n'+chosen.response : chosen.response);
  React.useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 4000);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    const value = field.current.value;
    if (!value.trim()) return;
    try {
      await navigator.clipboard.writeText(value);
      if (field.current?.value === value) setFeedback('Copied');
    } catch {
      if (field.current?.value !== value) return;
      field.current.select();
      setFeedback('Clipboard unavailable. Copy the selected text manually.');
    }
  }
  return <details className="ob-summary">
    <summary>Copy a summary</summary>
    <p id={id+'-hint'}>Write a note to paste into another chat. Nothing is sent or saved here.</p>
    {excerpts.length > 0 && <>
      <label htmlFor={id+'-excerpt'}>Reply excerpt</label>
      <div className="ob-excerpt">
        <select id={id+'-excerpt'} value={reply} onChange={event => setReply(event.target.value)}>
          <option value="">Choose a reply…</option>
          {excerpts.map(item => <option key={item.seq} value={item.seq}>
            Turn {item.turn} · {item.response}
          </option>)}
        </select>
        <button type="button" disabled={!next || next.length > 2000} onClick={() => {
          setText(next);
          setReply('');
          setFeedback('');
        }}>Add excerpt</button>
      </div>
    </>}
    <label htmlFor={id}>Summary</label>
    <textarea ref={field} id={id} value={text} rows={4} maxLength={2000} aria-describedby={id+'-hint'}
      onChange={event => { setText(event.target.value); setFeedback(''); }}/>
    <div className="ob-actions">
      <button type="button" onClick={copy} disabled={!text.trim()}>Copy summary</button>
      <span role="status">{feedback}</span>
    </div>
  </details>;
}

function BranchDialog({api, current, turns, busy, more, dismiss}) {
  const id = React.useId(), dialog = React.useRef(null), name = React.useRef(null);
  const [cut, setCut] = React.useState(''), [error, setError] = React.useState('');
  const {root, parent, unavailable} = api.tree(current);
  React.useLayoutEffect(() => {
    dialog.current.showModal();
    name.current.focus();
  }, []);
  function open(target) {
    if (api.open(target)) dialog.current?.close();
    else setError('That chat is no longer available.');
  }
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const choice = turns.find(turn => String(turn.seq) === cut);
    if (cut && !choice) return setError('That turn is no longer loaded. Choose a new starting point.');
    setError('');
    const result = await api.fork(current, name.current.value, choice?.seq);
    if (!dialog.current?.open) return;
    if (result.error) setError(result.error);
    else open(result.child);
  }
  return <dialog ref={dialog} className="ob-dialog" aria-labelledby={id} onClose={dismiss}>
    <div className="ob-heading">
      <h1 id={id}>Conversation branches</h1>
      <form method="dialog"><button aria-label="Close conversation branches">Close</button></form>
    </div>
    <div className="ob-body">
      <p>Branches copy chat history. They share the same files. Switching chats leaves files unchanged.</p>
      <p>Review inherited permissions and queued messages before continuing, especially from an earlier turn.</p>
      <nav aria-label="Branches in this tab">
        <h2>In this tab</h2>
        {unavailable && <p>{parent ? 'An earlier chat in this branch is unavailable.' : 'The parent chat is unavailable.'}</p>}
        <ul><Tree item={root} current={current} parent={parent} open={open}/></ul>
      </nav>
      <form method="dialog" aria-labelledby={id+'-new'} onSubmit={submit}>
        <h2 id={id+'-new'}>New alternative</h2>
        <label htmlFor={id+'-name'}>Branch name (required)</label>
        <input id={id+'-name'} name="name" ref={name} required maxLength={80} disabled={busy}
          onChange={() => setError('')}/>
        <label htmlFor={id+'-turn'}>Start after</label>
        {more && <p id={id+'-more'}>Load older replies in chat to see more starting points.</p>}
        <select id={id+'-turn'} name="turn" value={cut} disabled={busy} aria-describedby={more ? id+'-more' : undefined}
          onChange={event => { setCut(event.target.value); setError(''); }}>
          <option value="">Latest finished turn</option>
          {turns.map(item => <option key={item.seq} value={item.seq}>
            Turn {item.turn}{item.prompt ? ' · '+item.prompt : ''}
          </option>)}
        </select>
        <div className="ob-actions">
          <button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create branch'}</button>
          <span role="status">{error}</span>
        </div>
      </form>
      <Summary turns={turns}/>
    </div>
  </dialog>;
}

function LoadedDialog({useChat, ...props}) {
  const timeline = useChat(chat => chat.timeline);
  const previews = useChat(chat => chat.navigation.items());
  return <BranchDialog {...props} turns={branchTurns(timeline, previews)}/>;
}

function Branches({api, hooks}) {
  const {sessionId, useSession, useAccess, useChat, useSessions, useWorkspaces} = hooks;
  const [open, setOpen] = React.useState(false);
  const {busy, stopped} = React.useSyncExternalStore(api.subscribe, api.getSnapshot);
  const list = useSessions(s => s), spaces = useWorkspaces(s => s);
  const active = useSession(s => !s.subagent && !s.removed && !s.blank && s.openState === 'open');
  const more = useSession(s => s.hasMore);
  const read = useAccess('session/observeState'), fork = useAccess('session/fork'), rename = useAccess('session/rename');
  if (stopped || !active || !read || !fork || !rename || !ordinaryChat(list, spaces, sessionId)) return null;
  const props = {api, current:sessionId, busy, more, dismiss:() => setOpen(false)};
  return <>
    <button type="button" className="ob-launch" aria-label="Conversation branches" aria-haspopup="dialog"
      onClick={() => setOpen(true)}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/>
        <path d="M6 8v8m12-8c0 6-12 2-12 8"/>
      </svg>
      <span>Branches</span>
    </button>
    {open && (useChat ? <LoadedDialog {...props} useChat={useChat}/> : <BranchDialog {...props} turns={[]}/>)}
  </>;
}

export function registerBranches(ctx, navigation) {
  if (!branchesEnabled(window)) return;
  const api = createBranches(ctx, navigation, window);
  ctx.effect(() => () => api.dispose());
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name:'conversation.session.header.utilities', id:'orbit.branches', order:-25,
  }, hooks => <Branches key={hooks.sessionId} api={api} hooks={hooks}/>));
  return api;
}
