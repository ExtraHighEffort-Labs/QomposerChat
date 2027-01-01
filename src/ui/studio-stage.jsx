import { animateStudio } from './studio-motion.js';
import { createStudioArt } from './studio-art.js';
import { archivePlan, deskPoint, floorCapacity, floorNumber, floorPlan, minionSpots, roomSize, seatNumber, stripBays, studioStrip } from './studio-floor.js';
import { activityFor, appearance, watchActivity } from './studio-state.js';
import { Avatar, Glyph, ProjectIcon, scenery, useVisual } from './studio-shared.jsx';
import { useDeskMenu, useVisible } from './session-actions.jsx';

const previews = new Map();
// These are style samples, never cached chat contents or screenshots.
export function Thumbnail({ style, night, large = false }) {
  const ref = React.useRef(null);
  const [failed, fail] = React.useState(false);
  React.useLayoutEffect(() => {
    const dest = ref.current;
    if (!dest) return;
    try {
      const key = style + ':' + night;
      let sample = previews.get(key);
      if (!sample) {
        const canvas = document.createElement('canvas'),
          surface = document.createElement('canvas');
        const paint = createStudioArt({ canvas, surface, thumbnail: true, ...scenery(style, night) });
        paint(1, [null, null, { v: 1, start: 0, house: true }], true);
        sample = document.createElement('canvas');
        sample.width = 540;
        sample.height = 450;
        const g = sample.getContext('2d');
        g.drawImage(canvas, -91, 0, 720, 448);
        g.drawImage(surface, 26, 99, 486, 349);
        previews.set(key, sample);
      }
      const ctx = dest.getContext('2d');
      ctx.clearRect(0, 0, dest.width, dest.height);
      ctx.drawImage(sample, 0, 0, dest.width, dest.height);
    } catch {
      fail(true);
    }
  }, [style, night, large]);
  return failed ? (
    <ProjectIcon style={style} />
  ) : (
    <canvas aria-hidden="true" className="qc-thumbnail" ref={ref} width={large ? 540 : 162} height={large ? 450 : 135} />
  );
}

// The animation loop never schedules a React render. Only send pose changes
// to the controller, even if hundreds of chunks arrive during one action.
export function connectSeats(controller, studio, seats, paused) {
  if (!controller) return;
  const current = seats.slice();
  const dispose = [];
  let ready = false;
  current.forEach((seat, i) => {
    if (seat?.pose !== 0) return;
    const source = studio.activitySource(seat.id);
    if (!source) return;
    dispose.push(watchActivity(source, (activity) => {
      current[i] = { ...seat, activity };
      if (ready) controller.update(current, paused);
    }));
  });
  ready = true;
  controller.update(current, paused);
  return () => dispose.forEach((off) => off());
}

// Shift-click hands a named agent to the group composer. A plain click opens it.
function deskAction(row, enter, mention) {
  const address = (e) => e.shiftKey && mention && row.handle;
  return {
    'data-qc-handle': row.handle,
    // Otherwise the browser extends the page's text selection to the desk.
    onMouseDown: (e) => { if (address(e)) e.preventDefault(); },
    onClick(e) {
      if (!row.canOpen) return;
      if (address(e)) mention(row.handle);
      else enter(row);
    },
  };
}

function useDeskTip(items, studio, mention) {
  const [target, point] = React.useState(null);
  const id = React.useId();
  const row = target && items.find((item) => item.id === target.id);
  const pending=React.useRef();
  const keep=()=>clearTimeout(pending.current);
  const hide = () => { keep(); point(null); };
  const leave = () => { keep(); pending.current=setTimeout(hide,160); };
  React.useEffect(()=>keep,[]);
  React.useEffect(() => {
    if (!target) return;
    // The first Escape only dismisses the card. An expanded room stays open.
    const escape = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      point(null);
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [target]);
  function anchor(item) {
    const show = (el) => { keep(); point({ id: item.id, el }); };
    return {
      'aria-describedby': row?.id === item.id ? id : undefined,
      onPointerEnter: (e) => { if (e.pointerType !== 'touch') show(e.currentTarget); },
      onPointerLeave: item.deskId ? leave : hide,
      onFocus: (e) => { if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget); },
      onBlur: hide,
      onPointerDown: hide,
    };
  }
  const card = row && <DeskTip key={row.id} id={id} row={row} model={studio.model(row.id)} anchor={target.el}
    mention={!!mention && row.canOpen && !!row.handle} keep={keep} leave={leave} />;
  return { anchor, card, hide };
}

function DeskTip({ id, row, model, anchor, mention, keep, leave }) {
  const ref = React.useRef(null);
  React.useLayoutEffect(() => {
    const tip = ref.current;
    const stage = tip.parentElement;
    const floor = anchor.closest('.qc-floor');
    function position() {
      const strip = stage.closest('.qc-studio-dock[data-mode="strip"]');
      const box = stage.getBoundingClientRect();
      const desk = anchor.getBoundingClientRect();
      tip.hidden = !anchor.isConnected || desk.bottom <= box.top || desk.top >= box.bottom ||
        desk.right <= box.left || desk.left >= box.right;
      if (tip.hidden) return;
      const x = desk.left - box.left + (desk.width - tip.offsetWidth) / 2;
      const above = desk.top - box.top - tip.offsetHeight - 9;
      // A thin strip has no spare height. Hang the card below it rather than
      // cover the desk, its minions or a neighbor.
      const y = strip ? box.height + 5 : above >= 6 ? above : desk.bottom - box.top + 9;
      const end = strip ? document.documentElement.clientHeight - box.top : box.height;
      tip.style.left = Math.max(6, Math.min(box.width - tip.offsetWidth - 6, x)) + 'px';
      tip.style.top = Math.max(6, Math.min(end - tip.offsetHeight - 6, y)) + 'px';
    }
    position();
    const observer = new ResizeObserver(position);
    for (const node of [tip, stage, anchor]) observer.observe(node);
    floor?.addEventListener('scroll', position);
    return () => {
      observer.disconnect();
      floor?.removeEventListener('scroll', position);
    };
  }, [anchor, row, model]);
  const { pose, label } = appearance(row.state);
  return (
    <div className="qc-desk-tip" role="tooltip" id={id} ref={ref} data-pose={pose}
      onPointerEnter={keep} onPointerLeave={leave}
      data-complete={row.state === 'complete' || undefined}>
      <strong>{row.title}{row.handle && row.handle !== row.title && ' · @' + row.handle}</strong>
      {row.deskId && <p className="qc-helper-label">
        <Avatar id={row.id} deskId={row.deskId} state={row.state} /> Minion of {row.deskLabel}
      </p>}
      <div><span>{model}</span><small>{pose === 0 ? 'Working' : label}</small></div>
      {mention && <p className="qc-tip-mention"><kbd>Shift</kbd> + click to mention</p>}
    </div>
  );
}

// Follow the mounted stage. The dock removes it while hidden and mounts a new
// one later. The list can be open while the room resizes.
export function useStudioSize() {
  const stage = React.useRef(null), observer = React.useRef(null);
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  const measure = React.useCallback(() => {
    if (!stage.current) return;
    const { clientWidth: width, clientHeight: height } = stage.current;
    setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
  }, []);
  const ref = React.useCallback((node) => {
    observer.current?.disconnect();
    stage.current = node;
    if (!node) return;
    observer.current = new ResizeObserver(measure);
    observer.current.observe(node);
  }, [measure]);
  // Expanding resizes the stage in the same commit. Fit the room before the
  // browser paints it at the old size. An observer alone is a frame late.
  React.useLayoutEffect(measure);
  return { ref, ...size, capacity: floorCapacity(size.width) };
}

// Large archives would exceed canvas texture limits. Keep a single continuous
// map, drawing only a window of interactive rows when the owner zooms in.
function DeskMap({ ctx, items, enter, mention, showAgents, showMinions, view, studio }) {
  const tip = useDeskTip(items, studio, mention);
  const menu = useDeskMenu(ctx, items, enter, tip.hide);
  const ref = React.useRef(null),
    map = React.useRef(null);
  const { width, height, capacity } = view;
  const [expanded, expand] = React.useState(false);
  const anchor = React.useRef(0);
  const [scroll, setScroll] = React.useState(0);
  const layout = React.useMemo(
    () => archivePlan(items.length, width, height, capacity),
    [items.length, width, height, capacity],
  );
  const start = Math.max(0, Math.floor(scroll / 56) - 1);
  const end = Math.min(layout.floors, start + Math.ceil(height / 56) + 3);
  React.useLayoutEffect(() => {
    if (!expanded) return;
    ref.current.scrollTop = Math.max(0, Math.floor(anchor.current / capacity) * 56 - height / 2 + 28);
    setScroll(ref.current.scrollTop);
  }, [expanded, height, capacity]);
  React.useLayoutEffect(() => {
    if (expanded) return;
    const canvas = map.current,
      ctx = canvas?.getContext('2d');
    if (!ctx || !width || !height) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const step = layout.step;
    ctx.save();
    ctx.scale(2, 2);
    ctx.textAlign = 'right';
    ctx.font = 'bold ' + Math.min(14, step * 0.46) + 'px sans-serif';
    for (let floor = 0; floor < layout.floors; floor++) {
      const [left, y] = layout.origin(floor);
      ctx.fillStyle = '#99714a';
      if (step >= 24) ctx.fillText(String(floor + 1), left + step * 1.15, y + step * 0.66, step);
      ctx.fillRect(left + step * 1.4, y + step * 0.84, step * capacity, step * 0.06);
      for (let j = 0; j < capacity; j++) {
        const item = items[floor * capacity + j];
        if (!item) break;
        const x = left + (1.5 + j) * step;
        ctx.fillStyle = ['#27836a', '#da902c', '#8e9d98', '#ca4933'][appearance(item.state).pose] ?? '#858585';
        ctx.fillRect(x, y + step * 0.15, step * 0.8, step * 0.62);
        ctx.fillStyle = '#faf3df';
        for (const p of [0.22, 0.49]) ctx.fillRect(x + step * p, y + step * 0.37, step * 0.1, step * 0.19);
        if (item.minions?.length) ctx.fillRect(x+step*.68,y+step*.04,step*.23,step*.23);
      }
    }
    ctx.restore();
  }, [width, height, items, expanded, layout, capacity]);
  function trackScroll(e) {
    const top = e.currentTarget.scrollTop;
    if (expanded) anchor.current = Math.floor((top + height / 2) / 56) * capacity;
    setScroll(top);
  }
  return (
    <>
      <div ref={ref} className="qc-floor" onScroll={trackScroll}>
        {!expanded ? (
          <button
            type="button"
            className="qc-map"
            aria-label={'Zoom into ' + layout.floors + ' floors'}
            onClick={(e) => {
              const b = e.currentTarget.getBoundingClientRect();
              anchor.current = e.detail ? layout.locate(e.clientX - b.left, e.clientY - b.top) * capacity : 0;
              expand(true);
            }}
          >
            <canvas ref={map} width={width * 2} height={height * 2} />
          </button>
        ) : (
          <div className="qc-grid" style={{ height: (layout.floors + 1) * 56, '--desks': capacity }}>
            {Array.from({ length: end - start }, (_, i) => {
              const floor = start + i, first = floor * capacity;
              return (
                <div key={floor} role="group" aria-label={'Floor ' + (floor + 1)} style={{ top: floor * 56 }}>
                  <span aria-hidden="true">{String(floor + 1).padStart(2, '0')}</span>
                  {items.slice(first, first + capacity).map((row, j) => (
                    <div className="qc-archive-desk" key={row.id}>
                    <button
                      className="qc-map-seat"
                      disabled={!row.canOpen}
                      {...tip.anchor(row)}
                      {...menu.bind(row)}
                      {...deskAction(row, enter, mention)}
                      aria-label={row.title + ' · ' + appearance(row.state).label}
                      type="button"
                    >
                      <Avatar id={row.id} seat={seatNumber(first + j)} state={row.state} />
                    </button>
                    {row.minions?.length>0 && <button type="button" className="qc-helper-count"
                      aria-label={'Minions of '+row.title} onClick={()=>showMinions(row)}>+{row.minions.length}</button>}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <button
        type="button"
        className="qc-zoom"
        onClick={() => { tip.hide(); expanded ? expand(false) : showAgents(); }}
      >
        {expanded ? 'Fit room' : 'Find agent'}
        <Glyph name={expanded ? 'fit' : 'search'} />
      </button>
      {expanded && tip.card}
      {menu.dialog}
    </>
  );
}

export function Floor(props) {
  const items = useVisible(props.items);
  const count = items.length;
  const { width, height, capacity } = props.view;
  // A small group already on one floor doesn't need its art repainted
  // when a sidebar moves the room across an unused capacity threshold.
  const group = Math.min(capacity, Math.max(4, count));
  // Only a change to the visible bays should invalidate the background.
  const bays = props.panoramic && width && height ? stripBays(count, group, width, height) : 0;
  const plan = React.useMemo(() => bays ? studioStrip(count, group, bays) : floorPlan(count, group),
    [count, group, bays]);
  if (!width || !height) return null;
  return plan ? <Stage {...props} items={items} plan={plan} /> : <DeskMap {...props} items={items} />;
}
function Stage({ ctx, studio, style, plan, items, current, enter, mention, onEmpty, showAgents, showMinions, view }) {
  const { night, paused } = useVisual(studio);
  const host = React.useRef(null),
    back = React.useRef(null),
    layer = React.useRef(null),
    control = React.useRef(null);
  const [fallback, fail] = React.useState(false),
    [zoom, setZoom] = React.useState(null);
  const { width, height, capacity } = view;
  // The strip and the full room have unrelated scroll positions.
  React.useLayoutEffect(() => setZoom(null), [plan.strip]);
  const helpers=items.some(row=>row.minions?.length);
  const size = React.useMemo(()=>roomSize(plan, width, height, !!zoom,helpers),[plan,width,height,zoom,helpers]);
  // In the tiny multi-floor preview a single map target handles zoom.
  // Paint the same families as the zoomed view without overlapping buttons.
  const spots = React.useMemo(() => {
    const layout = plan.strip && size.overview && helpers ? roomSize(plan, width, height, true, helpers) : size;
    return minionSpots(plan, layout, items);
  }, [plan, size, items, width, height, helpers]);
  const tip = useDeskTip(items.concat(spots.flatMap(s=>s.row?[s.row]:[])),studio,mention);
  const menu = useDeskMenu(ctx, items, enter, tip.hide);
  const anchor = React.useRef(null);
  const seats = React.useMemo(() => {
    const next = Array(plan.seats.length).fill(null);
    if (!items.length) next[2] = { id: null, seat: 2, pose: 1, house: true };
    items.forEach((row, i) => {
      const seat = seatNumber(i);
      next[seat] = { id: row.id, seat, pose: appearance(row.state).pose, activity: activityFor(row.state) };
    });
    for (const spot of spots) {
      const {row,seat}=spot;
      if (row) next.push({id:row.id,seat,deskId:row.deskId,spot,
        pose:appearance(row.state).pose,activity:activityFor(row.state)});
    }
    return next;
  }, [items, plan, spots]);
  React.useLayoutEffect(() => {
    try {
      const instance = animateStudio({
        canvas: back.current,
        surface: layer.current,
        plan,
        ...scenery(style, night),
      });
      control.current = instance;
      fail(false);
      return () => {
        control.current = null;
        instance.dispose();
      };
    } catch {
      fail(true);
    }
  }, [style, night, plan]);
  React.useLayoutEffect(() => {
    return connectSeats(control.current, studio, seats, paused);
  }, [studio, seats, paused, night, style, plan]);
  React.useLayoutEffect(() => {
    const node = host.current;
    if (!zoom) {
      anchor.current = null;
      node.scrollLeft = node.scrollTop = 0;
      return;
    }
    const focused = node.querySelector('[data-seat]:focus');
    const seat = plan.seats[focused?.dataset.seat ?? anchor.current];
    node.scrollLeft = (seat ? (seat.x - 91) * size.scale : size.width * zoom.x) - width / 2;
    node.scrollTop = (seat ? (seat.y - 31) * size.scale : size.height * zoom.y) - height / 2;
  }, [zoom, width, height, plan, size.scale, size.width, size.height]);
  // Keep the nearest desk in view when a zoomed room reflows.
  // Scrolling never causes a React render.
  function rememberDesk(e) {
    const node = e.currentTarget;
    const x = (node.scrollLeft + Math.min(width, size.width) / 2) / size.scale + 91;
    const y = (node.scrollTop + Math.min(height, size.height) / 2) / size.scale + 31;
    let best = Infinity;
    for (const [i, seat] of plan.seats.entries()) {
      if (!seats[i]) continue;
      const distance = (seat.x - x) ** 2 + (seat.y - y) ** 2;
      if (distance < best) {
        best = distance;
        anchor.current = i;
      }
    }
  }
  function closer(e) {
    const box = e.currentTarget.getBoundingClientRect();
    setZoom(
      !e.detail
        ? { x: 0.5, y: 0.5 }
        : { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height },
    );
  }
  function pet(e) {
    if (!paused)
      e.currentTarget.firstChild.animate(
        [
          { opacity: 0 },
          { opacity: 1, transform: 'translateY(-20px)' },
          { opacity: 0, transform: 'translateY(-39px)' },
        ],
        1100,
      );
  }
  const point = (s) => deskPoint(plan.seats[s], plan);
  const stacked = plan.bases.length > 1;
  return (
    <>
      <div
        ref={host}
        className="qc-floor"
        onScroll={zoom ? rememberDesk : undefined}
        tabIndex={zoom ? 0 : undefined}
        role="region"
        aria-label={stacked ? 'Studio · ' + plan.bases.length + ' floors' : 'Studio floor'}
      >
        {fallback ? (
          <button type="button" onClick={items.length ? showAgents : onEmpty}>
            {items.length ? 'Browse agents' : 'New chat'}
          </button>
        ) : (
          <div className="qc-center">
            <div
              className="qc-illustration"
              style={{
                width: size.width,
                height: size.height,
                '--unit': size.scale + 'px',
                '--hit': size.hit + 'px',
                '--feet': size.scale * 35 + 'px',
              }}
            >
              <canvas aria-hidden="true" ref={back} />
              <canvas
                aria-hidden="true"
                ref={layer}
                className="qc-motion"
                style={{ top: (100 * 99) / plan.height + '%' }}
              />
              {stacked && size.width >= 110 && plan.bases.map((base, i) => (
                <span
                  key={i}
                  className="qc-level"
                  aria-hidden="true"
                  style={{ top: (100 * (base - 164)) / plan.height + '%' }}
                >
                  {String(i + 1).padStart(2, '0')}
                </span>
              ))}
              {size.overview && items.length > 0 ? (
                <button
                  type="button"
                  className="qc-map"
                  aria-label="Zoom into this part of the room"
                  onClick={closer}
                />
              ) : (
                items.map((row, i) => {
                  const index = seatNumber(i),
                    label = row.title + ' · ' + appearance(row.state).label +
                      (stacked ? ' · Floor ' + floorNumber(i, capacity) : '');
                  return (
                    <button
                      className="qc-desk"
                      key={row.id}
                      type="button"
                      {...tip.anchor(row)}
                      {...menu.bind(row)}
                      aria-label={'Open ' + label}
                      disabled={!row.canOpen}
                      aria-current={row.id === current || undefined}
                      style={point(index)}
                      data-status={row.state}
                      data-seat={index}
                      data-floor={floorNumber(i, capacity)}
                      {...deskAction(row, enter, mention)}
                    />
                  );
                })
              )}
              {!size.overview && spots.map(({row,parent,x,y,extra,diameter,seat})=>{
                const style={...deskPoint({x,y:y+31},plan),width:diameter,height:diameter};
                if (extra) return <button type="button" key={'more:'+parent.id} data-seat={seat}
                  className="qc-minion qc-helper-count" style={style} onClick={()=>{tip.hide();showMinions(parent);}}
                  aria-label={'Show '+extra+' more minions of '+(parent.handle?'@'+parent.handle:parent.title)}>+{extra}</button>;
                return <button type="button" key={row.id} className="qc-minion" style={style} data-seat={seat}
                  {...tip.anchor(row)} data-status={row.state} aria-current={row.id===current || undefined}
                  aria-label={row.title+' · Minion of '+row.deskLabel+' · '+appearance(row.state).label}
                  aria-disabled={!row.canOpen || undefined} {...deskAction(row,enter,mention)} />;
              })}
              {!items.length && onEmpty && (
                <button
                  type="button"
                  className="qc-desk qc-empty"
                  data-seat="2"
                  style={point(2)}
                  onClick={onEmpty}
                  aria-label="Start your first chat"
                />
              )}
              {size.scale >= 0.62 && (
                <button
                  type="button"
                  className="qc-cat"
                  aria-label="Pet Nori the studio cat"
                  onClick={pet}
                  style={{ top: (100 * 279) / plan.height + '%', left: (100 * 151) / plan.width + '%' }}
                >
                  <span aria-hidden="true">♥</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {!fallback && !size.overview && tip.card}
      {menu.dialog}
      {!fallback && (
        <button
          type="button"
          className="qc-zoom"
          aria-label={zoom ? 'Fit room' : 'Zoom in'}
          aria-pressed={!!zoom}
          onClick={() => { tip.hide(); setZoom(zoom ? null : { x: 0.5, y: 0.5 }); }}
        >
          {size.overview && !plan.strip && items.length > 0 && 'Zoom to select'}
          <Glyph name={zoom ? 'fit' : 'zoom'} />
        </button>
      )}
    </>
  );
}
