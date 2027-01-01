const batch = 20;

// Reset disclosure on filter changes without remounting every matching button.
export function AgentGroup({name, items, last, scope, ready, children}) {
  const [page, setPage] = React.useState(null);
  const [focused, setFocused] = React.useState(null);
  const group = React.useRef(null), controls = React.useRef(null), focusFrom = React.useRef(null);
  if (page && page.scope !== scope) setPage(null);
  // On disconnect every session moves into Recent. Don't expand this
  // temporary group because the user expanded the much smaller live one.
  const current = page?.scope === scope && page?.ready === ready ? page : null;
  // A new approval may belong to an old session at the end of Needs you.
  const limit = items[0]?.pending ? Infinity : current?.limit ?? batch;

  // Keep the same keyed button when a live sort pushes the focused agent
  // past the page boundary. A jump to the end mustn't mount all rows in between.
  const {buttons,timeFormats} = React.useMemo(() => {
    // A reveal renders this group without rerunning Agents. Give the row
    // renderer its own date formatting context for each new batch.
    const timeFormats = {};
    const buttons = items.slice(0, limit).map(row =>
      children(row, timeFormats, limit === Infinity ? undefined : () => setFocused(row.id)));
    return {buttons,timeFormats};
  }, [items, limit, children]);
  const index = focused !== null && items.length > limit ? items.findIndex(row => row.id === focused) : -1;
  const keepFocused = index >= limit && items[index].canOpen;
  const shown = buttons.length + Number(keepFocused);
  const remaining = items.length - shown;

  // Don't push later groups out of reach or keep moving the buttons forever.
  const auto = ready && last && remaining > 0 && limit < 3 * batch;
  React.useEffect(() => {
    if (!auto || typeof IntersectionObserver !== 'function') return;
    const target = controls.current;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (active && entries.at(-1).isIntersecting && !target.matches(':focus-within, :hover'))
        setPage({scope, ready, limit:limit + batch});
    }, {root: target.closest('.oc-agents'), rootMargin: '0px 0px 320px'});
    observer.observe(target);
    return () => { active = false; observer.disconnect(); };
  }, [auto, limit, scope, ready]);

  function reveal(next) {
    focusFrom.current = limit;
    setPage({scope, ready, limit:next});
  }
  // A live update can remove a focused paging button without a click.
  const watchControl = React.useCallback(button => () => {
    if (button === button.ownerDocument.activeElement) focusFrom.current ??= -1;
  }, []);
  React.useLayoutEffect(() => {
    if (focusFrom.current === null) return;
    const rows = group.current.querySelectorAll('.oc-agent');
    let i = focusFrom.current;
    focusFrom.current = null;
    if (i < 0 && !controls.current) {
      i = rows.length - 1;
      while (rows[i]?.disabled) i--;
    } else while (rows[i]?.disabled) i++;
    (rows[i] ?? controls.current?.querySelector('button') ?? group.current.querySelector('h2')).focus();
  });

  return <section className="oc-group" ref={group} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
  }}>
    <h2 tabIndex={-1}>{name}{remaining > 0 && ' · ' + shown + ' of ' + items.length}</h2>
    {keepFocused ? [...buttons,children(items[index],timeFormats)] : buttons}
    {remaining > 0 && <div className="oc-filters" ref={controls}>
      <span>{shown} of {items.length}</span>
      {remaining > batch && <button type="button" ref={watchControl} onClick={() => reveal(limit + batch)}>
        Show more<span className="oc-sr"> in {name}</span>
      </button>}
      <button type="button" ref={watchControl} onClick={() => reveal(Infinity)}>
        Show all<span className="oc-sr"> in {name}</span>
      </button>
    </div>}
  </section>;
}
