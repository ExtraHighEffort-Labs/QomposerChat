import { reviewRequest } from './review-api.js';
import { DemoPanel } from './demo-panel.jsx';
import { reviewSessions, reviewTurn, turnName, lineName, toggleHunks,
  previewRequest, undoRequest, feedback, fixRequest } from './review-view.js';

const filesLabel = n => n + (n === 1 ? ' file' : ' files');
const errors = {
  stale:'These changes no longer match the workspace. Refresh to check for newer changes.',
  expired:'The preview expired. Refresh and preview the selection again.',
  forbidden:'Review access is unavailable. Check your permissions or sign in again.',
  busy:'The session is busy. Refresh after it finishes.',
  unavailable:'This review is unavailable. Refresh to check for newer changes.',
  invalid:'The review could not be validated. Refresh to try again.',
  incomplete:'Some changes could not be verified. Check the workspace before continuing.',
  limit:'This review exceeds the available limits. Try an individual turn.',
};

function turnLabel({turn,at,files}) {
  const date = new Date(at);
  const time = Number.isFinite(date.getTime()) && date.toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'});
  return [turnName(turn),filesLabel(files),time].filter(Boolean).join(' · ');
}

function Totals({diff,preview}) {
  const check = diff.evidence;
  const counts = ['passed','failed'].filter(k => Number.isSafeInteger(check?.[k]) && check[k]>=0);
  return <div className="or-totals">
    <strong>{filesLabel(diff.files.length)}</strong>
    <span className="or-add">+{diff.added}</span><span className="or-remove">−{diff.removed}</span>
    {!preview && <span className="or-check" id="orbit-turn-check">
      {diff.turn===0 ? 'Select a single turn to see its checks.' :
        typeof check?.status === 'string' ? 'Last check ' + check.status : 'Check status unknown'}
      {counts.map(k => ' · ' + check[k] + ' ' + k)}
      {check && (check.stale || diff.stale) ? ' (outdated)' : ''}
    </span>}
  </div>;
}

function Pick({hunks,label,editor}) {
  const n = hunks.filter(h => editor.selected.has(h.id)).length;
  return <label className="or-pick">
    <input type="checkbox" checked={n===hunks.length} disabled={editor.busy}
      ref={node => {if (node) node.indeterminate = n>0 && n<hunks.length}}
      onChange={e => editor.select(toggleHunks(editor.selected,hunks,e.target.checked))}/>
    <span className="oc-sr">{label}</span>
  </label>;
}

function Hunk({file,hunk,editor}) {
  const {id,header,lines} = hunk;
  const drafts = editor?.drafts.filter(d => d.hunkId===id);
  const [shown,setShown] = React.useState(Math.max(100,...(drafts ?? []).map(d => d.lineIndex+1)));
  const [cursor,setCursor] = React.useState(0);
  const buttons = React.useRef([]), inputs = React.useRef([]);
  const label = file+' '+header;
  function move(event,index) {
    if (event.key!=='ArrowDown' && event.key!=='ArrowUp') return;
    const next = buttons.current[index + (event.key==='ArrowDown' ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); }
  }
  return <>
    <div className="or-hunk">
      {editor?.canUndo && <Pick hunks={[hunk]} label={'Select hunk in '+label} editor={editor}/>}
      <code>{header}</code>{!lines.length && <span>Empty file</span>}
    </div>
    {lines.slice(0,shown).map((line,index) => {
      const draft = drafts?.find(d => d.lineIndex===index);
      const name = file + ', ' + lineName(line);
      const blocked = !draft && editor?.drafts.length>=12;
      return <React.Fragment key={index}>
        <div className="or-line" data-kind={line.type}>
          {editor && <button type="button" className="or-note" tabIndex={cursor===index ? 0 : -1}
            ref={node => {buttons.current[index]=node}} onFocus={()=>setCursor(index)}
            aria-label={(draft?'Edit comment on ':'Add comment on ')+name}
            aria-disabled={blocked||editor.busy} onKeyDown={e=>move(e,index)}
            onClick={()=>{
              if (blocked || editor.busy) return;
              if (draft) inputs.current[index].focus();
              else editor.change([...editor.drafts,{hunkId:id,lineIndex:index,text:''}]);
            }}>{draft?'✎':'+'}</button>}
          <span>{line.old}</span><span>{line.new}</span>
          <b>{line.type==='add'?'+':line.type==='remove'?'−':' '}</b>
          <code>{line.text}{line.ending && <small className="or-ending">{line.ending}</small>}</code>
        </div>
        {draft && <div className="or-comment">
          <label>Comment on {lineName(line)}
            <textarea rows={2} ref={node=>{inputs.current[index]=node}} autoFocus={!draft.text} autoComplete="off"
              maxLength={500} value={draft.text} readOnly={editor.busy}
              onChange={e=>editor.change(editor.drafts.map(d => d===draft ? {...d,text:e.target.value} : d))}/>
          </label>
          <span>{draft.text.length} / 500</span>
          <button type="button" disabled={editor.busy} aria-label={'Remove comment on '+name}
            onClick={()=>{buttons.current[index].focus();editor.change(editor.drafts.filter(d => d!==draft))}}>Remove</button>
        </div>}
      </React.Fragment>;
    })}
    {shown<lines.length && <button className="or-more" type="button" onClick={()=>setShown(shown+100)}>
      Show more lines ({lines.length-shown} remaining)
    </button>}
  </>;
}

function Diff({diff,editor}) {
  return diff.files.map(({file,kind,hunks})=><section key={file} className="or-file" dir="ltr">
    <div className="or-file-title">
      {editor?.canUndo && <Pick hunks={hunks} label={'Select file '+file} editor={editor}/>}
      <h2><bdi>{file}</bdi></h2><span>{kind}</span>
    </div>
    {hunks.map(hunk=><Hunk key={hunk.id} file={file} hunk={hunk} editor={editor}/>)}
  </section>);
}

function Fix({view,notes,back,submit,busy}) {
  const id = React.useId();
  return <div className="or-body">
    <form className="or-fix" onSubmit={e=>{
      e.preventDefault();
      const {requestLimit,minutes,consent} = e.currentTarget.elements;
      if (consent.checked && !busy) submit(requestLimit.valueAsNumber,minutes.valueAsNumber);
    }}>
      <p>{view.managed ? 'A worker will address these comments. An independent reviewer shares the same limits. Track the run in Agents.'
        : 'QomposerChat will send these comments as a follow-up in the original chat. This run has no independent reviewer.'}</p>
      <pre>{notes.text}</pre>
      <div className="or-fields">
        <label>Request limit (3–50)
          <input name="requestLimit" type="number" inputMode="numeric" min={3} max={50} step={1}
            defaultValue={12} required disabled={busy}/>
        </label>
        <label>Minutes (1–60)
          <input name="minutes" type="number" inputMode="numeric" min={1} max={60} step={1}
            defaultValue={20} required disabled={busy}/>
        </label>
      </div>
      <label className="or-consent" id={id}>
        <input name="consent" type="checkbox" required disabled={busy}/>
        I approve real model requests up to these limits. Charges may apply.
      </label>
      <div className="or-actions">
        <button type="button" autoFocus disabled={busy} onClick={back}>Back to changes</button>
        <button type="submit" className="or-primary" aria-describedby={id} disabled={busy}>
          {view.managed?'Start fix and review':'Send follow-up'}
        </button>
      </div>
    </form>
  </div>;
}

function CopyFeedback({notes}) {
  const [status,setStatus] = React.useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(notes.text);
      setStatus('Copied');
    } catch {
      setStatus('Select and copy the feedback below.');
    }
  }
  return <>
    <button type="button" disabled={!notes} onClick={copy}>Copy feedback</button>
    <span role="status">{status}</span>
    {status && status!=='Copied' && <textarea aria-label="Review feedback" readOnly autoFocus
      onFocus={e=>e.target.select()} value={notes.text}/>}
  </>;
}

const loading = {load:'Loading changes…',preview:'Preparing undo preview…',undo:'Undoing changes…',fix:'Starting the fix…'};
const snapshotKey = view => JSON.stringify([view.sessionId,view.turn,view.revision]);

function Panel({rows,sessionId}) {
  const title = React.useId();
  const dialog = React.useRef(null), active = React.useRef(null), cache = React.useRef(new Map());
  const [state,setState] = React.useState({});
  const {sessions,source,turn,view,selected,drafts,preview,fix,pending,message,error} = state;
  const busy = !!pending, writing = pending==='undo' || pending==='fix';
  const merge = patch => setState(previous=>({...previous,...patch}));

  function reset() {
    active.current?.abort();
    active.current = null;
    cache.current.clear();
    setState({});
  }
  React.useLayoutEffect(()=>{
    function signOut() { reset(); dialog.current?.close(); }
    window.addEventListener('orbit:signout',signOut);
    return ()=>{
      window.removeEventListener('orbit:signout',signOut);
      active.current?.abort();
      active.current = null;
    };
  },[]);

  // The ref also locks the interval before React commits a disabled button.
  // A closed dialog cannot receive results, even if the transport ignores abort.
  async function run(action,work) {
    if (active.current || !dialog.current?.open) return;
    const controller = new AbortController();
    active.current = controller;
    const current = () => active.current===controller && dialog.current?.open;
    const timer = setTimeout(()=>controller.abort(),30000);
    let request = action;
    merge({pending:action,error:null,message:null});
    try {
      await work(async body=>{
        request = body.action;
        const result = await reviewRequest(body,controller.signal);
        if (!current() || controller.signal.aborted) throw Error('Review cancelled');
        return result;
      });
    } catch (e) {
      const fallback = request==='fix' ? 'Couldn’t confirm the run. Check the session before retrying.'
        : request==='undo' ? 'Couldn’t confirm the undo. Check the workspace before retrying.'
        : 'Couldn’t load the review. Select Refresh to try again.';
      if (current()) merge({error:Object.hasOwn(errors,e?.code)?errors[e.code]:fallback,
        preview:null,fix:false,view:request==='show'||request==='list'?null:
          {...view,stale:view.stale || e?.code==='stale',canUndo:false,canFix:false}});
    } finally {
      clearTimeout(timer);
      if (current()) { active.current=null; merge({pending:null}); }
    }
  }

  async function show(send,source,turn) {
    const sessionId = source.sessionId;
    merge({source,turn,view:null,preview:null,fix:false});
    const view = reviewTurn(sessionId,turn,await send({action:'show',sessionId,turn}));
    const saved = cache.current.get(snapshotKey(view));
    merge({view,selected:new Set(),drafts:saved?.drafts ?? [],sent:saved?.sent});
  }
  function refresh() {
    run('load',async send=>{
      merge({view:null,sessions:null,source:null});
      const choices = reviewSessions(await send({action:'list'}),rows,sessionId);
      merge({sessions:choices});
      const prior = choices.find(item=>item.sessionId===source?.sessionId);
      const next = prior ?? choices[0];
      if (next) await show(send,next,prior?.turns.find(t=>t.turn===turn)?.turn ?? next.turns[0].turn);
    });
  }
  function prepareUndo() {
    run('preview',async send=>{
      const diff = await send(previewRequest(view,selected));
      merge({preview:{diff,body:undoRequest(view,selected,diff)}});
    });
  }
  function undo() {
    run('undo',async send=>{
      const {restored} = await send(preview.body);
      if (!Number.isSafeInteger(restored) || restored<1) throw Error('Undo not confirmed');
      merge({message:'Restored '+filesLabel(restored)+'.'});
      await show(send,source,turn);
    });
  }
  function start(requestLimit,minutes) {
    run('fix',async send=>{
      const result = await send(fixRequest(view,drafts,requestLimit,minutes));
      if (!result?.id || !result.workerId) throw Error('Run not confirmed');
      cache.current.set(snapshotKey(view),{drafts,sent:true});
      merge({fix:false,sent:true,message:view.managed?'Fix started. Track the run in Agents.':'Follow-up started in the original chat.'});
    });
  }
  function back() {
    merge({preview:null,fix:false});
  }
  const editor = view && {
    selected,drafts,busy,canUndo:view.canUndo && !state.sent,
    select:next=>merge({selected:next}),
    change:next=>{
      cache.current.set(snapshotKey(view),{drafts:next,sent:state.sent});
      merge({drafts:next});
    },
  };
  const notes = view && feedback(view,drafts);
  const length = drafts?.reduce((n,d)=>n+d.text.length,0);
  const heading = preview?'Confirm undo':fix?(view.managed?'Fix and review':'Fix in chat'):'Review changes';
  return <>
    <button type="button" className="oc-review-open" aria-haspopup="dialog"
      onClick={()=>{reset();dialog.current.showModal();refresh()}}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm3 6h6m-3-3v6m-3 4h6"/>
      </svg>
      {sessionId==null?'Review changes':'Changes'}
    </button>
    <dialog className="oc-review" ref={dialog} aria-labelledby={title}
      onCancel={e=>{
        if (writing || fix || preview) e.preventDefault();
        if (!writing && (fix || preview)) back();
      }}
      onClose={()=>{if (!dialog.current?.open) reset()}}>
      <header>
        <h1 id={title}>{heading}</h1>
        {!preview && !fix && <button type="button" aria-disabled={busy} onClick={busy?undefined:refresh}>Refresh</button>}
        <form method="dialog"><button type="submit" autoFocus disabled={writing}>Close</button></form>
      </header>
      <div className="or-info">
        {source && <div className="or-fields">
          <label>Session
            <select value={sessions.indexOf(source)} disabled={busy||!!preview||fix||sessions.length===1}
              onChange={e=>{
                const next=sessions[e.target.selectedIndex];
                run('load',send=>show(send,next,next.turns[0].turn));
              }}>
              {sessions.map((item,i)=><option value={i} key={item.sessionId}>{item.label}</option>)}
            </select>
          </label>
          <label>Changes
            <select value={turn} disabled={busy||!!preview||fix||source.turns.length===1}
              onChange={e=>{
                const next=source.turns[e.target.selectedIndex];
                run('load',send=>show(send,source,next.turn));
              }}>
              {source.turns.map(item=><option value={item.turn} key={item.turn}>{turnLabel(item)}</option>)}
            </select>
          </label>
        </div>}
        <p role="status">{loading[pending] || message || (sessions?.length===0 && 'No retained changes to review.')}</p>
        {error && <p role="alert">{error}</p>}
        {view && !fix && <>
          <Totals diff={preview?.diff ?? view} preview={preview}/>
          {preview ? <p className="or-warning">This patch will be applied to your workspace. Only the selected changes will be undone.</p>
            : view.stale ? <p className="or-warning">Outdated comparison. The workspace has changed. You can still copy feedback.</p>
            : !view.files.length ? <p>All changes in this comparison have been undone.</p>
            : editor.canUndo && <p>Select files or hunks to undo. Only files that still match can be previewed.</p>}
        </>}
      </div>
      {view && (fix ? <Fix view={view} notes={notes} back={back} submit={start} busy={busy}/>
        : preview ? <>
          <div className="or-body" key="preview" tabIndex={0} role="region" aria-label="Undo preview">
            <Diff diff={preview.diff}/>
          </div>
          <footer className="or-actions">
            <button type="button" autoFocus onClick={back} disabled={busy}>Back to changes</button>
            <button type="button" className="or-danger" onClick={undo} disabled={busy}>Confirm undo</button>
          </footer>
        </> : <>
          <div className="or-body" key="diff" tabIndex={0} role="region" aria-label="Unified diff">
            {view.demo && <DemoPanel key={snapshotKey(view)} view={view} busy={busy}/>}
            {!!view.files.length && <p>Use + to comment on a line. Move between lines with ↑ and ↓. Drafts clear when you close or undo changes.</p>}
            <Diff diff={view} editor={editor}/>
          </div>
          <footer className="or-actions">
            {editor.canUndo && <button type="button" disabled={busy||!selected.size||selected.size>1024} onClick={prepareUndo}>
              Preview undo{selected.size ? ' ('+selected.size+')' : ''}
            </button>}
            {editor.canUndo && selected.size>1024 && <span role="alert">Select up to 1,024 hunks.</span>}
            <span className="or-count">{drafts.length} / 12 comments{drafts.length>0 && ' · '+length+' / 2400'}
              {drafts.length>0 && !notes && (length>2400?' · Shorten comments':drafts.some(d=>!d.text.trim())
                ?' · Fill in or remove empty comments':' · Remove invalid characters')}
            </span>
            <CopyFeedback key={notes?.text} notes={notes}/>
            {view.canFix && notes?.tooLong && <span role="alert">Shorten or split your feedback before requesting a fix.</span>}
            {view.canFix && !state.sent && <button type="button" className="or-primary"
              disabled={!notes || notes.tooLong || busy} onClick={()=>merge({fix:true})}>
              {view.managed?'Fix and review…':'Fix in chat…'}
            </button>}
          </footer>
        </>)}
    </dialog>
  </>;
}

export function ReviewPanel({rows=[],sessionId}) {
  return <Panel key={JSON.stringify([sessionId])} rows={rows} sessionId={sessionId}/>;
}
