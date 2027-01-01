import { appearance } from './studio-state.js';
import { matches, timeLabel } from './sessions.js';
import {
  archivedRows, capabilities, failure, manageable, removed, removeForever, setArchived,
} from './session-actions.js';

const useStore = (store) => React.useSyncExternalStore(
  React.useCallback((fn) => store.subscribe(fn), [store]), () => store.getSnapshot());

// Deleted chats leave the floor at once, without waiting for a host refresh.
export function useVisible(items) {
  const gone = useStore(removed);
  return React.useMemo(() => gone.size ? items.filter((row) => !gone.has(row.id)) : items, [items, gone]);
}

function DeleteDialog({ row, remove, close }) {
  const dialog = React.useRef(null), cancel = React.useRef(null);
  const id = React.useId();
  const [busy, setBusy] = React.useState(false), [error, report] = React.useState('');
  React.useLayoutEffect(() => {
    const el = dialog.current;
    el.showModal();
    cancel.current.focus();
    return () => el.close();
  }, []);
  async function confirm() {
    if (busy) return;
    setBusy(true);
    report('');
    try {
      await remove(row);
    } catch (reason) {
      report(failure(reason) ?? 'Couldn’t confirm the deletion. Check the list before trying again.');
      setBusy(false);
    }
  }
  return (
    <dialog ref={dialog} className="sa-dialog" aria-labelledby={id} aria-describedby={id + '-text'}
      onCancel={(e) => { e.preventDefault(); if (!busy) close(); }}>
      <h1 id={id}>Delete this chat permanently?</h1>
      <div id={id + '-text'}>
        <p><strong>{row.title}</strong></p>
        <p>This also deletes its subagents and side conversations. It can’t be undone.</p>
        <p>Branched chats, shared group messages and your project files stay.</p>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" ref={cancel} disabled={busy} onClick={close}>Cancel</button>
        <button type="button" className="sa-danger" disabled={busy} onClick={confirm}>
          {busy ? 'Deleting…' : 'Delete permanently'}
        </button>
      </footer>
    </dialog>
  );
}

const scopes = '.qc-modal,.qc-stage,.oc-agents,.qc-rail';
// The row or desk that opened an action may be gone when it finishes.
function restoreFocus(opener, scope) {
  requestAnimationFrame(() => {
    if (opener?.isConnected && !opener.disabled) opener.focus({ preventScroll: true });
    else if (document.activeElement === document.body || !document.activeElement?.isConnected)
      scope?.querySelector('input:enabled,button:enabled')?.focus({ preventScroll: true });
  });
}

// One controller serves a whole list or room. Notices use the host's toast,
// except inside a modal where a toast behind it can't be read or clicked.
export function useSessionActions(ctx, onChanged) {
  const [target, choose] = React.useState(null), [message, setMessage] = React.useState('');
  const pending = React.useRef(new Set());
  function notify(opener, text, success, action) {
    if (opener?.closest?.('dialog')) setMessage(text);
    else ctx.contextMenus.notify(text, success, action);
  }
  async function archive(row, value, opener) {
    if (pending.current.has(row.id)) return;
    pending.current.add(row.id);
    setMessage('');
    const scope = opener?.closest?.(scopes);
    try {
      await setArchived(ctx, row, value);
      notify(opener, value ? 'Chat archived.' : 'Chat restored.', true, value ? {
        label: 'Undo', failureLabel: 'Couldn’t restore this chat.',
        run: async () => {
          await setArchived(ctx, row, false);
          onChanged?.({ sessionId: row.id, action: 'unarchive' });
        },
      } : undefined);
      onChanged?.({ sessionId: row.id, action: value ? 'archive' : 'unarchive' });
    } catch (error) {
      notify(opener, failure(error) ?? (value ? 'Couldn’t archive this chat.' : 'Couldn’t restore this chat.'), false);
    } finally {
      pending.current.delete(row.id);
      restoreFocus(opener, scope);
    }
  }
  function ask(row, opener) {
    setMessage('');
    choose({ row, opener, scope: opener?.closest?.(scopes) });
  }
  function close() {
    choose(null);
    restoreFocus(target.opener, target.scope);
  }
  async function remove(row) {
    await removeForever(ctx, row);
    close();
    notify(target.opener, 'Chat deleted.', true);
    onChanged?.({ sessionId: row.id, action: 'delete' });
  }
  const dialog = target && <DeleteDialog key={target.row.id} row={target.row} remove={remove} close={close} />;
  return { archive, ask, dialog, message };
}

function MenuItems({ ctx, row, actions, onRename, trigger, hide }) {
  // Keep an open menu current when the agent starts, stops or is archived.
  useStore(ctx.workspaces.list);
  useStore(ctx.uiSession.sessionStatus);
  const { archived, busy, move, remove } = capabilities(ctx, row);
  const run = (fn) => () => { hide(); fn(); };
  return (
    <>
      {onRename && <button type="button" onClick={run(onRename)}>Rename</button>}
      {move && <button type="button" disabled={busy && !archived}
        onClick={run(() => actions.archive(row, !archived, trigger.current))}>{archived ? 'Restore' : 'Archive'}</button>}
      {remove && <button type="button" className="sa-danger" disabled={busy}
        onClick={run(() => actions.ask(row, trigger.current))}>Delete…</button>}
      {busy && <p>Stop this agent or answer its request first.</p>}
      {!onRename && !move && <p>This device can’t change this chat.</p>}
    </>
  );
}

function ActionPopover({ id, trigger, label, closed, children }) {
  const ref = React.useRef(null);
  React.useLayoutEffect(() => {
    const menu = ref.current, box = trigger.current.getBoundingClientRect();
    const hide = () => menu.hidePopover();
    const toggled = (e) => { if (e.newState === 'closed') closed(); };
    menu.addEventListener('toggle', toggled);
    menu.showPopover({ source: trigger.current });
    const below = box.bottom + 4;
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, box.right - menu.offsetWidth)) + 'px';
    menu.style.top = (below + menu.offsetHeight <= innerHeight - 8
      ? below : Math.max(8, box.top - menu.offsetHeight - 4)) + 'px';
    menu.querySelector('button:enabled')?.focus({ preventScroll: true });
    window.addEventListener('resize', hide);
    document.addEventListener('scroll', hide, true);
    return () => {
      menu.removeEventListener('toggle', toggled);
      window.removeEventListener('resize', hide);
      document.removeEventListener('scroll', hide, true);
    };
  }, []);
  return (
    <div ref={ref} id={id} popover="auto" role="group" aria-label={label} className="sa-menu">
      {children(() => ref.current?.hidePopover())}
    </div>
  );
}

// An input keeps this native control distinct from the row's open button.
export function SessionMenu({ ctx, row, actions, onRename }) {
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef(null), pressed = React.useRef(false);
  const id = React.useId();
  if (!manageable(row)) return null;
  const label = 'Actions for ' + row.title;
  return (
    <>
      <input type="button" ref={trigger} className="sa-trigger" value="⋯" aria-label={label} title="Chat actions"
        aria-expanded={open} aria-controls={open ? id : undefined}
        // Pressing outside dismisses the menu before the click arrives.
        onPointerDown={() => { pressed.current = open; }}
        onClick={(e) => setOpen(!(e.detail ? pressed.current : open))} />
      {open && (
        <ActionPopover id={id} trigger={trigger} label={label} closed={() => setOpen(false)}>
          {(hide) => <MenuItems ctx={ctx} row={row} actions={actions} onRename={onRename} trigger={trigger} hide={hide} />}
        </ActionPopover>
      )}
    </>
  );
}

export function SessionActions({ ctx, row, onChanged, onRename }) {
  const actions = useSessionActions(ctx, onChanged);
  if (!manageable(row)) return null;
  return (
    <span className="sa-actions">
      <SessionMenu ctx={ctx} row={row} actions={actions} onRename={onRename} />
      <span role="status" className="sa-status">{actions.message}</span>
      {actions.dialog}
    </span>
  );
}

// Board row: the caller's native button, with its actions beside it.
export function SessionRow({ ctx, row, children, onFocus, ...button }) {
  const visible = useVisible(React.useMemo(() => [row], [row]));
  if (!visible.length) return null;
  return (
    <div className="sa-row" onFocus={onFocus}>
      <button type="button" {...button}>{children}</button>
      <SessionActions ctx={ctx} row={row} />
    </div>
  );
}

export function deskActions(ctx, row, { enter, archive, ask }) {
  const { archived, busy, move, remove } = capabilities(ctx, row);
  const note = busy ? ' · agent is working' : '';
  return [
    { id: 'open', label: 'Open chat', disabled: !row.canOpen, run: () => enter(row) },
    ...(move && !archived ? [{ id: 'archive', label: 'Archive' + note, disabled: busy, separatorBefore: true,
      icon: { key: 'workspace.archive' }, run: () => archive(row) }] : []),
    ...(remove ? [{ id: 'delete', label: 'Delete…' + note, disabled: busy, danger: true,
      icon: { key: 'workspace.delete' }, run: () => ask(row) }] : []),
  ];
}

// Reuse the host's popup, including its keyboard, focus and touch behavior.
// A private target kind leaves the sidebar's own session menu unchanged.
export function useDeskMenu(ctx, items, enter, hideTip) {
  const actions = useSessionActions(ctx);
  const kind = 'studio-desk-' + React.useId();
  const latest = React.useRef(null), opener = React.useRef(null);
  latest.current = { items, enter, actions };
  React.useEffect(() => ctx?.contextMenus.register({
    id: 'orbit.desk', target: kind, order: 10,
    observe: () => [ctx.workspaces.list, ctx.uiSession.sessionStatus],
    resolve({ sessionId }) {
      const { items, enter, actions } = latest.current;
      const row = items.find((item) => item.id === sessionId);
      return row ? deskActions(ctx, row, {
        enter,
        archive: (row) => actions.archive(row, true, opener.current),
        ask: (row) => actions.ask(row, opener.current),
      }) : [];
    },
  }), [ctx, kind]);
  const bind = (row) => ctx ? {
    onContextMenu(e) {
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget, box = el.getBoundingClientRect();
      // The keyboard's menu key has no pointer position.
      const point = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left, y: box.bottom };
      opener.current = el;
      el.focus({ preventScroll: true });
      hideTip();
      ctx.contextMenus.open({ kind, value: { sessionId: row.id } }, point);
    },
  } : undefined;
  return { bind, dialog: actions.dialog };
}

export function ArchivedList({ ctx, workspaceId, studio, query, actions }) {
  const list = useStore(ctx.sessions.list), spaces = useStore(ctx.workspaces.list);
  const statuses = useStore(ctx.uiSession.sessionStatus), gone = useStore(removed);
  const rows = React.useMemo(() => archivedRows(list, spaces, statuses, workspaceId, gone),
    [list, spaces, statuses, workspaceId, gone]);
  const results = rows.filter((row) => matches(row.title, query));
  const now = Date.now(), formats = {};
  return (
    <div className="qc-chats sa-archive">
      {results.map((row) => {
        const { move, remove, busy } = capabilities(ctx, row);
        const helpers = list.projectionsBySession?.[row.id]?.values?.subagentCatalog?.length ?? 0;
        return (
          <div className="sa-row" key={row.id}>
            <details>
              <summary>
                <span className="qc-text"><strong>{row.title}</strong><small>{timeLabel(row.updated, now, formats)}</small></span>
              </summary>
              <dl>
                <dt>Status</dt><dd>{appearance(row.state).label}</dd>
                <dt>Model</dt><dd>{studio.model(row.id)}</dd>
                <dt>Last active</dt><dd>{row.updated > 0 ? new Date(row.updated).toLocaleString() : 'Unknown'}</dd>
                <dt>Subagents</dt><dd>{helpers}</dd>
                <dt>Chat ID</dt><dd>{row.id}</dd>
              </dl>
              <p>Restore this chat to read or continue it.</p>
              {remove && <button type="button" className="sa-danger" disabled={busy}
                onClick={(e) => actions.ask(row, e.currentTarget)}>Delete permanently…</button>}
            </details>
            {move && <button type="button" aria-label={'Restore ' + row.title}
              onClick={(e) => actions.archive(row, false, e.currentTarget)}>Restore</button>}
          </div>
        );
      })}
      {!results.length && <p>{query ? 'No matching archived chats' : 'No archived chats in this project.'}</p>}
    </div>
  );
}
