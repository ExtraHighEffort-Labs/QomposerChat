import { appearance } from './studio-state.js';
import {
  restMood,
  minionLook,
  minionTraits,
  robotCoat,
  robotFace,
  robotFor,
  robotGear,
  robotMode,
  robotShape,
  robotTone,
} from './studio-robot.js';
const paths = {
  crown: 'm3 6 5 4 4-7 4 7 5-4-2 11H5L3 6Zm3 15h12',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  restore: 'M4 9h5V4m6 0v5h5M9 20v-5H4m16 0h-5v5',
  home: 'm3 10 9-7 9 7v10h-6v-7H9v7H3z',
  up: 'M12 20V4m-7 7 7-7 7 7',
  styles: 'M12 3a9 9 0 1 0 0 18c1.5 0 2.2-.9 2.2-2 0-1.3-1.1-1.7-1.1-2.8 0-1 .8-1.6 1.8-1.6H17a4 4 0 0 0 4-4C21 6.3 17 3 12 3ZM7.3 12.5h.1M9 8h.1M14.5 7.5h.1',
  eye: 'M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  plugins: 'M4 4h6v6H4zM14 14h6v6h-6zM4 14h6v6H4zM17 2l4 4-4 4-4-4z',
  settings: 'M3 7h9m6 0h3M3 17h3m6 0h9M18 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM12 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  schedules: 'M4 5h16v15H4zM8 3v4m8-4v4M4 10h16M8 14h2m4 0h2M8 17h2',
  agents: 'M5 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM8 12v2m8-2v2M12 6V2',
  zoom: 'M15.5 15.5 21 21M10 7v6m-3-3h6M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  fit: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M9 9h6v6H9z',
  more: 'M5 12h.3M12 12h.3M19 12h.3',
  down: 'm6 9 6 6 6-6',
  close: 'M5 5l14 14M5 19 19 5',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.7M3 12h.7M3 18h.7',
  folder: 'M3 17.5V6a2 2 0 0 1 2-2h5l2 2.5h7A2 2 0 0 1 21 8.5v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  search: 'M15.5 15.5 21 21M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  play: 'M6.5 4.7 19 12 6.5 19.3z',
  pause: 'M8 5v14M16 5v14',
  moon: 'M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  room: 'M12 2 3 7v10l9 5 9-5V7L12 2zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  chat: 'M5 17a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-6l-5 4zM6.5 8h8M6.5 12h5',
  panel: 'M3 4h18v16H3zM9 4v16',
  next: 'm9 5 7 7-7 7',
  prev: 'm15 5-7 7 7 7',
  add: 'M12 4v16M4 12h16',
  error: 'M12 3 2 20h20ZM12 9v4m0 3v.5',
  ask: 'M21.4 12a9.4 9.4 0 1 1-18.8 0 9.4 9.4 0 1 1 18.8 0M9.6 10a2.5 2.5 0 1 1 3.4 2.3L12 13.5M12 16.6v.1',
  done: 'M21.4 12a9.4 9.4 0 1 1-18.8 0 9.4 9.4 0 1 1 18.8 0M8 12l3 3 5-6',
};
export function Glyph({ name }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'pause' || name === 'more' ? 3 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Tool({ name, label, run, className, labels }) {
  return (
    <button type="button" className={className} aria-label={label} title={label} onClick={run}>
      <Glyph name={name} />
      {labels && label}
    </button>
  );
}
export function Signal({ state, full = false }) {
  const { pose, label } = appearance(state);
  return (
    <span className="qc-signal" data-pose={pose}>
      {pose === 0 ? (
        <span aria-hidden="true" className="qc-beat">
          <i />
          <i />
          <i />
        </span>
      ) : (
        <Glyph name={state === 'complete' ? 'done' : pose === 2 ? 'moon' : pose === 3 ? 'error' : 'ask'} />
      )}
      {full && label}
    </span>
  );
}
export function useValue(store, get) {
  const subscribe = React.useCallback((fn) => store.subscribe(fn), [store]);
  return React.useSyncExternalStore(subscribe, get ?? (() => store.getSnapshot()));
}
const local = { getSnapshot: () => 'connected', subscribe: () => () => {} };
export function useOnline(ctx) {
  return useValue(ctx.get('connection')?.state ?? local) === 'connected';
}
export function useVisual(studio) {
  const paused = useValue(studio.motion);
  const night = useValue(studio.theme);
  return { night, paused };
}
export function Tools({ studio, labels = false }) {
  const { paused, night } = useVisual(studio);
  return (
    <div className="qc-tools">
      <Tool
        labels={labels}
        label={paused ? 'Play motion' : 'Pause motion'}
        name={paused ? 'play' : 'pause'}
        run={studio.motion.toggle}
      />
      {studio.theme.available && (
        <Tool
          labels={labels}
          label={night ? 'Use light theme' : 'Use dark theme'}
          name={night ? 'sun' : 'moon'}
          run={() => studio.theme.toggle()}
        />
      )}
      <Tool labels={labels} label="Toggle sidebar" className="qc-sidebar" name="panel" run={studio.sidebar} />
    </div>
  );
}

export function ProjectIcon({ style }) {
  return (
    <svg className="qc-mark" width="32" height="32" viewBox="0 0 36 36" aria-hidden="true">
      <rect
        x=".5"
        y=".5"
        width="35"
        height="35"
        rx="11"
        fill={['#1c4236', '#244b62', '#ab5438', '#403f6b'][style]}
      />
      {style === 0 ? (
        <>
          <circle cx="18" cy="18" r="6" fill="#ffce6e" />
          <path
            d="M18 5v4m0 18v4M5 18h4m18 0h4M9 9l3 3m12 12 3 3M9 27l3-3m12-12 3-3"
            stroke="#fff4c6"
            strokeLinecap="round"
            strokeWidth="1.9"
          />
        </>
      ) : style === 1 ? (
        <>
          <path d="m6 25 8-16 5 10 4-7 7 13Z" fill="#bed8df" />
          <path d="m11 15 3-6 3 6-3-1z" fill="white" />
          <circle cx="23" cy="9" r="2.9" fill="#ffce70" />
        </>
      ) : style === 2 ? (
        <>
          <path d="M18 28C2 19 13 7 25 6c2 10 0 17-7 22" fill="#ffdeb6" />
          <path d="M12 29q2-8 10-17" stroke="#ac5636" strokeWidth="1.7" fill="none" />
        </>
      ) : (
        <>
          <path d="M18 7A11 11 0 1 0 29 21 9.5 9.5 0 0 1 18 7Z" fill="#ffda81" />
          <path d="m24 7 1 4 4 1-4 1-1 4-1-4-4-1 4-1Z" fill="#fff7db" />
        </>
      )}
    </svg>
  );
}
// The same character as the room and the chat header, drawn as a portrait.
export function Avatar({ id, seat, state, activity = state, deskId }) {
  if (deskId) return <MiniAvatar id={id} deskId={deskId} state={state} activity={activity} />;
  const bot = robotFor({ id, seat });
  const mode = robotMode({ pose: appearance(state).pose, activity });
  const coat = robotCoat(bot),
    look = robotShape(bot);
  const tone = robotTone[mode],
    mood = restMood[mode];
  const { topper } = look,
    [x, y, r] = topper.light;
  const part = ([d, fill, stroke, width], i) => (
    <path
      key={i}
      d={d}
      fill={fill ? (coat[fill] ?? fill) : 'none'}
      stroke={stroke ? (coat[stroke] ?? stroke) : undefined}
      strokeWidth={width}
    />
  );
  return (
    <svg
      className="qc-avatar"
      viewBox="-22.5 -58 45 45"
      width="28"
      height="28"
      aria-hidden="true"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {[[look.body, 'side', 'edge', 0.8], [look.bodyPlate, 'accent']].map(part)}
      <g transform={`translate(${topper.x} ${topper.y})`}>
        {topper.parts.map(part)}
        <circle cx={x} cy={y} r={r + 0.2} fill={tone} stroke={coat.dark} strokeWidth="1.1" />
      </g>
      {[
        [look.shell, 'side', 'edge', 0.9],
        [look.plate, 'shell'],
        look.chin && [look.chin, null, 'sideDark', 1],
        [look.screen, 'glassDeep', 'dark', 1.2],
      ]
        .filter(Boolean)
        .map(part)}
      {robotFace(bot, mood).map(([kind, a, b, c, d, e, f, width], i) =>
        kind === 'box' ? (
          <rect key={i} x={a} y={b} width={c} height={d} rx={e} opacity={f} fill={tone} />
        ) : kind === 'ring' ? (
          <circle key={i} cx={a} cy={b} r={c} strokeWidth={d} stroke={tone} fill="none" />
        ) : (
          <path key={i} d={`M${a} ${b}Q${c} ${d} ${e} ${f}`} strokeWidth={width} stroke={tone} fill="none" />
        ),
      )}
      {robotGear(bot, mood).map(([d, color, width, alpha], i) => (
        <g key={i} opacity={alpha}>{part(width ? [d, null, color, width] : [d, color], 0)}</g>
      ))}
      {look.ears.map(part)}
    </svg>
  );
}
function MiniAvatar({ id, deskId, state, activity }) {
  const bot=minionTraits(id,deskId), rig=minionLook(bot);
  const tone=robotTone[robotMode({pose:appearance(state).pose,activity})];
  const parts=list=>list.map(([path,fill,stroke,width],i)=>
    <path key={i} d={path} fill={rig.coat[fill]??'none'} stroke={rig.coat[stroke]} strokeWidth={width} />);
  return (
    <svg className="qc-avatar qc-mini-avatar" viewBox="-17 -19 34 34" width="24" height="24"
      aria-hidden="true" strokeLinecap="round" strokeLinejoin="round">
      {parts(rig.feet)}{parts(rig.hat)}{parts(rig.shell)}{parts(rig.arm)}
      <g transform="scale(-1 1)">{parts(rig.arm)}</g>
      {[-4.2,4.2].map(x=><g key={x} transform={'translate('+x+' 0)'}>
        {bot.eyes==='goggles' && <circle r="4.1" fill="none" stroke={rig.coat.trim} />}
        {state==='failed' || state==='complete'
          ? <path d={state==='failed'?'M-2 -2L2 2M2 -2L-2 2':'M-2 1L0 -1.6L2 1'} stroke={tone} strokeWidth="1.6" fill="none" />
          : <ellipse rx={rig.eye} ry="3.2" fill={tone} />}
      </g>)}
    </svg>
  );
}
export function scenery(style, night) {
  return { night: night || style === 3, alt: style === 1 || style === 3, palette: style };
}
