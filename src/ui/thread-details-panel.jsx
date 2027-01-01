import { menuItems, preferences, visibleSections } from './thread-details.js';

function useChoices() {
  const store = preferences();
  return React.useSyncExternalStore(store.subscribe, store.getSnapshot);
}

export function useVisible(sections) {
  const choices = useChoices();
  return React.useMemo(() => visibleSections(sections, choices), [sections, choices]);
}

// Keep the popover inside the window, wherever it was opened.
export function place(point, size, view, gap = 8) {
  const fit = (at, length, room) => Math.max(gap, Math.min(at, room - length - gap));
  return {left:fit(point.x, size.width, view.width), top:fit(point.y, size.height, view.height)};
}

export function useMenu() {
  const popover = React.useRef(null), trigger = React.useRef(null), pressed = React.useRef(false);
  const [open, setOpen] = React.useState(false);
  return React.useMemo(() => {
    function show(point) {
      const element = popover.current;
      if (!element) return;
      if (!element.matches(':popover-open')) element.showPopover();
      const {left, top} = place(point(element), element.getBoundingClientRect(), {width:window.innerWidth, height:window.innerHeight});
      element.style.left = left+'px';
      element.style.top = top+'px';
      element.querySelector('input')?.focus({preventScroll:true});
    }
    return {
      popover, trigger, open, setOpen,
      // A press on the button first dismisses the open popover. Remember that
      // it was open, or the click that follows would show it again.
      press() { pressed.current = !!popover.current?.matches(':popover-open'); },
      toggle() {
        const open = pressed.current || popover.current?.matches(':popover-open');
        pressed.current = false;
        if (open) return popover.current?.hidePopover();
        const at = trigger.current.getBoundingClientRect();
        show(element => ({x:at.right - element.offsetWidth, y:at.bottom + 6}));
      },
      close() {
        popover.current?.hidePopover();
        trigger.current?.focus({preventScroll:true});
      },
      // Rows with their own menu, selected text and dialogs keep theirs.
      context(event) {
        if (event.defaultPrevented || event.target.closest?.('dialog, input, textarea, [data-terminal], [popover]') ||
            String(window.getSelection?.() ?? '')) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        // The keyboard's menu key reports no pointer position.
        const point = event.clientX || event.clientY ? {x:event.clientX, y:event.clientY} : {x:box.left + 12, y:box.top + 40};
        show(() => point);
      },
    };
  }, [open]);
}

function Icon({name}) {
  return <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={name === 'close' ? 'M6 6l12 12M18 6 6 18' : name === 'pin' ? 'M9 3h6l-1 7 4 3v2H6v-2l4-3-1-7Zm3 12v6' : 'M4 7h9m5 0h2M4 17h2m5 0h9M18 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM11 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z'}/>
  </svg>;
}

export function Header({menu, sections, pinned, fits, pin, close}) {
  const id = React.useId();
  const choices = useChoices(), store = preferences();
  const tests = !!document.querySelector('meta[name="orbit-test-setup"][content="on"]');
  const rows = menuItems(sections, tests);
  const any = visibleSections(sections, choices).length > 0;
  React.useEffect(() => {
    if (!menu.open) return;
    const hide = () => menu.popover.current?.hidePopover();
    window.addEventListener('resize', hide);
    return () => window.removeEventListener('resize', hide);
  }, [menu]);
  const hint = pinned ? 'Unpin from beside the chat' : fits ? 'Pin beside the chat' : 'Pin beside the chat when there is room';
  return <header className="td-head">
    <div className="td-bar">
      <h2>Thread details</h2>
      <button type="button" className="td-pin" data-pinned={pinned} aria-label={hint} title={hint} onClick={() => pin(!pinned)}>
        <Icon name="pin"/><span>{pinned ? 'Unpin' : 'Pin'}</span>
      </button>
      <button type="button" className="td-customize" ref={menu.trigger} aria-haspopup="dialog" aria-expanded={menu.open}
        aria-controls={id} aria-label="Choose what to show" title="Choose what to show" onPointerDown={menu.press} onClick={menu.toggle}>
        <Icon name="customize"/>
      </button>
      {close && <button type="button" className="td-close" aria-label="Close thread details" title="Close thread details" onClick={close}>
        <Icon name="close"/>
      </button>}
    </div>
    {!any && <p className="td-none">Everything is hidden. <button type="button" onClick={store.reset}>Show all</button></p>}
    <div id={id} ref={menu.popover} popover="auto" role="dialog" aria-labelledby={id+'-title'} className="td-menu"
      onToggle={event => menu.setOpen(event.newState === 'open')}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        // Close only this popover, not the floating panel or a running turn.
        event.preventDefault();
        event.stopPropagation();
        menu.close();
      }}>
      <strong id={id+'-title'}>Choose what to show</strong>
      <ul>{rows.map(([item, label]) => <li key={item}><label>
        <input type="checkbox" checked={choices[item] !== false} onChange={event => store.set(item, event.target.checked)}/>
        <span>{label}</span>
      </label></li>)}</ul>
      <p>Empty sections stay hidden.</p>
      <button type="button" disabled={!Object.keys(choices).length} onClick={store.reset}>Show all</button>
    </div>
  </header>;
}
