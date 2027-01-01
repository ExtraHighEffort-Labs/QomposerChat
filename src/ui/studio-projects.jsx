import { addProject, validFolder, scenes, appearance } from './studio-state.js';
import { floorNumber, seatNumber } from './studio-floor.js';
import { matches, timeLabel } from './sessions.js';
import { Avatar, Glyph, ProjectIcon, Signal } from './studio-shared.jsx';
import { Thumbnail } from './studio-stage.jsx';
import { ArchivedList, SessionMenu, useSessionActions, useVisible } from './session-actions.jsx';
import { browseFolder, destination, folderMatches, suggestions } from './studio-folders.js';

export function Modal({ title, close, busy, children, variant = '' }) {
  const ref = React.useRef(null);
  const heading = React.useId();
  React.useLayoutEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className={'qc-modal ' + variant}
      ref={ref}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onClick={(e) => {
        if (!busy && e.target === ref.current) {
          const b = e.target.getBoundingClientRect();
          if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close();
        }
      }}
    >
      <div className="qc-dialog-title">
        <h1 id={heading}>{title}</h1>
        <button type="button" disabled={busy} aria-label="Close" onClick={close}>
          <Glyph name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function ProjectList({ spaces, stats, selected, choose, night, thumbnails = false }) {
  const [query, search] = React.useState('');
  const choices = spaces.items.filter((p) => matches(p.title + ' ' + (p.path ?? ''), query));
  const titles = new Set(),
    duplicates = new Set();
  for (const p of spaces.items) {
    if (titles.has(p.title)) duplicates.add(p.title);
    titles.add(p.title);
  }
  return (
    <>
      {thumbnails && (
        <label className="qc-search">
          <Glyph name="search" />
          <input
            type="search"
            autoComplete="off"
            placeholder="Find a project"
            aria-label="Find a project"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
      )}
      <div className="qc-projects">
        {choices.map((p) => {
          const count = stats.get(p.workspaceId),
            total = count?.total ?? 0;
          return (
            <button
              type="button"
              key={p.workspaceId}
              aria-current={p.workspaceId === selected?.workspaceId || undefined}
              title={p.path || p.title}
              onClick={() => choose(p.workspaceId)}
            >
              {thumbnails ? <Thumbnail style={p.scene} night={night} /> : <ProjectIcon style={p.scene} />}
              <span className="qc-text">
                <strong>{p.title}</strong>
                {duplicates.has(p.title) && <small className="qc-row-path">{p.path}</small>}
                <small>
                  {total} {total === 1 ? 'agent' : 'agents'}
                  {count?.waiting ? ' · ' : null}
                  {count?.waiting ? (
                    <b>{count.waiting} waiting</b>
                  ) : count?.active ? (
                    ' · ' + count.active + ' active'
                  ) : null}
                </small>
              </span>
              {p.workspaceId === selected?.workspaceId && <Glyph name="done" />}
            </button>
          );
        })}
        {!choices.length && <p>{query ? 'No matching projects' : 'No projects yet'}</p>}
      </div>
    </>
  );
}

// Archive controls need the host context. Without it, keep the plain list.
export function AgentList({ ctx, workspaceId, studio, items: rows, capacity, enter, onChanged, deskId }) {
  const [query, search] = React.useState(''), [archive, showArchive] = React.useState(false);
  const [focusDesk,focus] = React.useState(deskId);
  const items = useVisible(rows);
  const actions = useSessionActions(ctx, onChanged);
  const results = React.useMemo(
    () => {
      const match=row=>matches([row.title,row.chatTitle,row.handle && '@'+row.handle,
        row.parent,appearance(row.state).label].join(' '),query);
      return items.flatMap((parent,i)=>{
        if (focusDesk && parent.id!==focusDesk) return [];
        const showAll=match(parent);
        const children=(parent.minions??[]).filter(child=>showAll || match(child));
        return showAll || children.length ? [parent,...children].map(row=>({
          row,seat:seatNumber(i),floor:floorNumber(i,capacity),
        })) : [];
      });
    },
    [items, query, capacity, focusDesk],
  );
  const now = Date.now(),
    formats = {};
  return (
    <>
      {ctx && (
        <div className="sa-tabs" role="group" aria-label="Show chats">
          <button type="button" aria-pressed={!archive} onClick={() => showArchive(false)}>Active</button>
          <button type="button" aria-pressed={archive} onClick={() => showArchive(true)}>Archived</button>
        </div>
      )}
      <label className="qc-search">
        <Glyph name="search" />
        <input
          type="search"
          autoComplete="off"
          aria-label={archive ? 'Find an archived chat' : 'Find a chat or status'}
          placeholder={archive ? 'Find an archived chat' : 'Find a chat or status'}
          value={query}
          onChange={(e) => {focus(null);search(e.target.value);}}
        />
      </label>
      {ctx && <p role="status" className="sa-status">{actions.message}</p>}
      {!archive && focusDesk && (
        <button type="button" className="qc-all-agents" onClick={() => focus(null)}>
          <Glyph name="prev" />Show all agents
        </button>
      )}
      {archive ? (
        <ArchivedList ctx={ctx} workspaceId={workspaceId} studio={studio} query={query} actions={actions} />
      ) : <div className="qc-chats">
        {results.map(({ row, seat, floor }, i) => (
          <React.Fragment key={row.id}>
            {items.length > capacity && results[i - 1]?.floor !== floor && (
              <h2>Floor {floor}</h2>
            )}
            <div className="sa-row" data-minion={row.deskId ? true : undefined}>
              <button type="button" disabled={!row.canOpen} onClick={() => enter(row)}>
                <Avatar id={row.id} seat={seat} state={row.state} deskId={row.deskId} />
                <span className="qc-text">
                  <strong>{row.title}{row.minions?.length>0 && <span className="qc-helpers">+{row.minions.length}</span>}</strong>
                  <small>{[row.handle && '@' + row.handle, row.chatTitle !== row.title && row.chatTitle,
                    row.deskId ? 'Minion of '+row.deskLabel : row.parent, timeLabel(row.updated, now, formats)].filter(Boolean).join(' · ')}</small>
                </span>
                <Signal state={row.state} full />
              </button>
              {ctx && !row.deskId && <SessionMenu ctx={ctx} row={row} actions={actions} />}
            </div>
          </React.Fragment>
        ))}
        {!results.length && <p>{query ? 'No matching agents' : 'No agents in this project yet.'}</p>}
      </div>}
      {actions.dialog}
    </>
  );
}

function DirectoryPicker({ studio, fresh, select, clearError }) {
  const input = React.useRef(null);
  const listId = React.useId();
  const [text, setText] = React.useState('');
  const [result, setResult] = React.useState(null);
  const [pending, setPending] = React.useState(true);
  const [hidden, showHidden] = React.useState(false);
  const [active, highlight] = React.useState(-1);
  const current = React.useRef(null);
  const navigate = React.useCallback((path, typed = false) => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    const { signal } = request;
    select(null);
    highlight(-1);
    clearError('');
    setText(path ?? '');
    setResult((old) => typed ? suggestions(old?.directory, path) : null);
    setPending(path !== '');
    if (path === '') return;
    const timer = setTimeout(async () => {
      try {
        const next = await browseFolder(studio.listDirectory, path, signal);
        if (signal.aborted) return;
        setResult(next);
        if (!next.filter) {
          highlight(-1);
          select(next.directory);
          // Leave the caret and trailing separator alone during a typed query.
          if (!typed) setText(next.directory.path);
        }
      } catch {
        if (!signal.aborted) setResult(null);
      } finally {
        if (!signal.aborted) setPending(false);
      }
    }, typed ? 160 : 0);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }, [studio, select, clearError]);
  React.useEffect(() => {
    navigate(undefined);
    return () => current.current?.abort();
  }, [navigate]);
  const entries = React.useMemo(() => result ? folderMatches(result, hidden) : [], [result, hidden]);
  const up = result?.filter ? result.directory.path : result?.directory.crumbs.at(-2)?.path;
  const option = (index) => listId + '-' + index;
  React.useLayoutEffect(() => {
    if (active >= 0) document.getElementById(option(active))?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);
  function keydown(e) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (entries.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const last = entries.length - 1;
      highlight(e.key === 'ArrowDown' ? Math.min(active + 1, last) : active < 0 ? last : Math.max(0, active - 1));
    } else if (e.key === 'Escape' && active >= 0) {
      e.preventDefault();
      highlight(-1);
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      const match = entries[active] ?? (result?.filter && entries[0]);
      if (match) {
        e.preventDefault();
        navigate(match.path);
      } else if (e.key === 'Enter') {
        // Never create a folder on Enter while editing the location.
        e.preventDefault();
        if (result && !result.filter) input.current.form.querySelector('[type="submit"]:enabled')?.focus();
        else if (text) navigate(text, true);
      }
    }
  }
  const issue = pending ? '' : !text ? 'Enter a full folder path.'
    : !result ? 'Could not read this folder. Check the path and permissions.'
    : result.filter && !entries.length ? 'No matching folders. Check the path or show hidden folders.' : '';
  return (
    <div className="qc-location">
      <label>
        {fresh ? 'Create in' : 'Existing folder'}
        <span className="qc-path">
          <Glyph name="folder" />
          <input
            ref={input} value={text} role="combobox" aria-expanded="true" aria-autocomplete="list"
            aria-controls={listId} aria-describedby={listId + '-status'} aria-invalid={!!issue}
            aria-activedescendant={entries[active] ? option(active) : undefined}
            placeholder="Type or paste a folder path" autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={(e) => navigate(e.currentTarget.value, true)} onKeyDown={keydown} onBlur={() => highlight(-1)}
          />
        </span>
      </label>
      <div className="qc-path-tools">
        <button type="button" onClick={() => navigate(undefined)}><Glyph name="home" />Home</button>
        <button type="button" disabled={!up} onClick={() => navigate(up)}><Glyph name="up" />Up</button>
        <button type="button" aria-pressed={hidden} onClick={() => { highlight(-1); showHidden(!hidden); }}>
          <Glyph name="eye" />Hidden
        </button>
      </div>
      <div className="qc-results">
        <div className="qc-folders" role="listbox" aria-label="Folders" id={listId} aria-busy={pending}
          key={JSON.stringify([result?.directory.path, result?.filter, hidden])}>
          {entries.map((entry, i) => (
            <button key={entry.path} id={option(i)} type="button" role="option" tabIndex={-1} aria-selected={active === i}
              onMouseDown={(e) => e.preventDefault()} onClick={() => navigate(entry.path)}>
              <Glyph name="folder" /><span>{entry.name}</span><Glyph name="next" />
            </button>
          ))}
        </div>
        <p id={listId + '-status'} role="status" data-invalid={!!issue}>
          {issue || (pending && !entries.length ? 'Reading folder…' : !entries.length ? 'No visible subfolders.'
            : result.directory.truncated ? 'Only the first folders are shown.'
            : result.filter ? entries.length + (entries.length === 1 ? ' match' : ' matches') + ' · Tab to complete'
            : '')}
        </p>
      </div>
    </div>
  );
}

const moods = ['Sunny hills', 'City views', 'Warm earth', 'After hours'];
export function NewProject({ studio, night, canMake, close, opened }) {
  const native = studio.picker === 'native';
  const [mode, setMode] = React.useState(canMake ? 'new' : 'existing');
  const [name, rename] = React.useState(''),
    [style, selectStyle] = React.useState(0);
  const [folder, setFolder] = React.useState(null);
  const [created, setCreated] = React.useState(null);
  const [error, report] = React.useState(''),
    [busy, setBusy] = React.useState(false);
  const lock = React.useRef(false),
    live = React.useRef(false);
  React.useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function pickNative() {
    if (lock.current || !studio.online()) return;
    lock.current = true;
    setBusy(true);
    report('');
    try {
      const path = await studio.pickDirectory();
      if (path && live.current && studio.online()) setFolder({ path });
    } catch {
      if (live.current) report('Could not open the desktop folder chooser.');
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  }
  const fresh = mode === 'new';
  const valid = !!folder && (!fresh || (canMake && validFolder(name)));
  async function submit(event) {
    event.preventDefault();
    if (!valid || lock.current) return;
    lock.current = true;
    setBusy(true);
    report('');
    let made = created;
    try {
      const project = await addProject(
        { parent: folder.path, name: fresh ? name : undefined, created: made },
        {
          allowed: () => live.current && studio.online(),
          mkdir: studio.createDirectory,
          adopt: studio.adopt,
          onCreated: (path) => {
            made = path;
            if (live.current) setCreated(path);
          },
        },
      );
      if (!live.current || !studio.online()) return;
      studio.styles.set(project.workspaceId, style);
      opened(project.workspaceId);
    } catch {
      if (live.current)
        report(
          made
            ? 'Folder created. Could not open it as a project. Retry to open the same folder.'
            : fresh
              ? 'Could not create that folder. Check its name and permissions.'
              : 'Could not open this project. Check the folder and permissions.',
        );
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  }
  function selectMode(value) {
    setMode(value);
    report('');
  }
  return (
    <Modal title="New project" close={close} busy={busy} variant="qc-project-dialog">
      <form onSubmit={submit} className="qc-project-form">
        <div className="qc-project-body">
          <fieldset disabled={busy || !!created}>
            {canMake && (
              <div className="qc-mode" role="group" aria-label="Project folder">
                <button type="button" aria-pressed={fresh} onClick={() => selectMode('new')}>
                  New folder
                </button>
                <button type="button" aria-pressed={!fresh} onClick={() => selectMode('existing')}>
                  Existing folder
                </button>
              </div>
            )}
            {fresh && (
              <div className="qc-name">
                <label>
                  Project name
                  <input
                    type="text" name="folder" maxLength={128} autoComplete="off"
                    placeholder="Name your folder" value={name} aria-invalid={!!name && !validFolder(name)}
                    onChange={(e) => { rename(e.target.value); report(''); }}
                  />
                </label>
                <p role="status">
                  {name && !validFolder(name) ? 'Use one folder name without separators or trailing spaces.'
                    : folder && name ? <>Will create: <bdi>{destination(folder.path, name)}</bdi></>
                    : 'A new folder will be created in the location below.'}
                </p>
              </div>
            )}
            {native ? (
              <button className="qc-native" type="button" onClick={pickNative}>
                <Glyph name="folder" />
                {folder?.path || 'Choose or create a folder on this computer'}
              </button>
            ) : (
              <DirectoryPicker studio={studio} fresh={fresh} select={setFolder} clearError={report} />
            )}
          </fieldset>
          <fieldset className="qc-room-picker" disabled={busy}>
            <legend>Room style</legend>
            <div className="qc-style-preview" data-scene={style}>
              <Thumbnail style={style} night={night} large />
            </div>
            <div className="qc-styles">
              {scenes.map((label, n) => (
                <label key={label}>
                  <input type="radio" name="style" value={n} checked={style === n} onChange={() => selectStyle(n)} />
                  <ProjectIcon style={n} />
                  <span>{label}<small>{moods[n]}</small></span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        {/* The footer stays on screen in a short window, so the error belongs there. */}
        <footer>
          {error && <p role="alert">{error}</p>}
          <button type="button" disabled={busy} onClick={close}>Cancel</button>
          <button className="qc-primary" type="submit" disabled={!valid || busy}>
            {busy ? 'Opening…' : fresh && !created ? 'Create project' : 'Open project'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
