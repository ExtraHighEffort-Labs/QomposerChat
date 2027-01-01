// One character per session, shared by the room, the chat companion and the
// list portrait. Everything here is pure: a session ID and a clock in, plain
// shapes and numbers out. The canvas and the SVG only differ in how they draw.
//
// Shapes use the head's own space. Its neck is at 0,-20 and the shell spans
// roughly -18…18 by -46…-19. The face looks to the left.
const { PI, sin, max, min, floor, round, abs } = Math;
const clip = (n) => max(0, min(1, n));
const ease = (t, a, b) => ((t = clip((t - a) / (b - a))), t * t * (3 - 2 * t));

export function robotHash(text, salt = 0) {
  let h = 2166136261 ^ Math.imul(salt + 1, 0x9e3779b1);
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
function noise(seed, n) {
  let h = Math.imul(seed ^ Math.imul(n + 11, 0x9e3779b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
  return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
}
export function tint(hex, n) {
  const v = parseInt(hex.slice(1), 16);
  return (
    '#' +
    [v >> 16, (v >> 8) & 255, v & 255]
      .map((q) => max(0, min(255, round(q * n))).toString(16).padStart(2, '0'))
      .join('')
  );
}

const box = (x, y, w, h, r) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
  `h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`;
const oval = (x, y, a, b = a) =>
  `M${x - a} ${y}a${a} ${b} 0 1 1 ${2 * a} 0a${a} ${b} 0 1 1 ${-2 * a} 0z`;

// Enamel shell, its shaded side, the main accent, a contrasting trim, and the
// smoked glass of the visor. Status color stays in the eyes and lights only.
const palettes = [
  ['#fff0cc', '#bc9a75', '#388b84', '#e6a23c', '#3f544d', '#162621'],
  ['#fbe6c8', '#bb9270', '#d0643a', '#2f7468', '#57473c', '#271c18'],
  ['#dfe6c4', '#94a17a', '#5f8a4a', '#e0913f', '#46543c', '#1a2417'],
  ['#fbdf9d', '#c4984c', '#c9573c', '#3f8086', '#5a4a34', '#271e14'],
  ['#f7d2bf', '#b8816f', '#b84f62', '#eab452', '#573f48', '#26191f'],
  ['#d6e5e3', '#859fa2', '#3f7fae', '#e28a3c', '#3a5163', '#15222d'],
  ['#e6dcec', '#9a8bab', '#7a68ad', '#e5ae4a', '#4a4263', '#1d1a2e'],
  ['#cde8d6', '#7da58f', '#2f8a76', '#d9693f', '#34554f', '#132522'],
  ['#efbf97', '#a8714c', '#8a4b36', '#58a79a', '#543c33', '#241815'],
  ['#ccd4ce', '#7c8a86', '#dc9f24', '#b5533a', '#43504f', '#1a2222'],
];

const heads = {
  crt: {
    top: -46,
    shell: box(-18, -46, 36, 27, 9),
    plate: box(-16, -44.5, 29, 23.7, 7),
    screen: box(-15.15, -41.8, 25.9, 18.6, 6.57),
    band: 'M-19-34V-38Q-19-48-9-48H9Q19-48 19-38V-34',
  },
  boxy: {
    top: -45.5,
    shell: box(-18.5, -45.5, 37, 26.5, 3.4),
    plate: box(-16.4, -43.9, 29.4, 23.4, 2.4),
    screen: box(-14.9, -41.8, 25.6, 16.6, 2),
    band: 'M-19.6-34V-44Q-19.6-47.6-16-47.6H16Q19.6-47.6 19.6-44V-34',
    chin: 'M-13.6-22.8H-6M7.4-22.8h2.4',
  },
  dome: {
    top: -48,
    shell: 'M-18-23V-30A18 18 0 0 1 18-30V-23Q18-19 14-19H-14Q-18-19-18-23Z',
    plate: 'M-16-24.4V-30A14.5 15 0 0 1 13-30V-24.4Q13-20.8 9.4-20.8H-12.4Q-16-20.8-16-24.4Z',
    screen: 'M-14.9-27V-30.4A12.8 12 0 0 1 10.7-30.4V-27Q10.7-23.2 7-23.2H-11.2Q-14.9-23.2-14.9-27Z',
    band: 'M-19-33A19 17.4 0 0 1 19-33',
  },
  chamfer: {
    top: -46,
    shell: 'M-18-39L-11-46H11L18-39V-26L11-19H-11L-18-26Z',
    plate: 'M-16-39.2L-10.8-44.4H7.8L13-39.2V-26L7.8-20.8H-10.8L-16-26Z',
    screen: 'M-14.9-37.5L-10.6-41.8H6.3L10.6-37.5V-27.5L6.3-23.2H-10.6L-14.9-27.5Z',
    band: 'M-19.4-34V-39.6L-11.6-47.6H11.6L19.4-39.6V-34',
  },
  capsule: {
    top: -44.4,
    shell: box(-19.5, -44.4, 39, 25.2, 12.4),
    plate: box(-17.2, -42.9, 30.8, 22, 10.9),
    screen: box(-15.7, -40.5, 26.8, 17, 8.4),
    band: 'M-19.6-34Q-18.6-46.6-7-46.6H7Q18.6-46.6 19.6-34',
  },
  bucket: {
    top: -46,
    shell: 'M-15-46H15Q19.6-46 18.9-41.4L16.4-22.6Q15.9-19 12.2-19H-12.2Q-15.9-19-16.4-22.6L-18.9-41.4Q-19.6-46-15-46Z',
    plate: 'M-13.6-44.4H10.4Q14-44.4 13.5-40.8L11.6-24Q11.2-20.8 8-20.8H-11Q-14.2-20.8-14.6-24L-16.6-40.8Q-17-44.4-13.6-44.4Z',
    screen: 'M-12.4-42H8.4Q11.8-42 11.4-39L10-26.4Q9.6-23.4 6.6-23.4H-10.4Q-13.4-23.4-13.8-26.4L-15.2-39Q-15.6-42-12.4-42Z',
    band: 'M-19.2-34L-20.2-42Q-20.6-48-15.6-48H15.6Q20.6-48 20.2-42L19.2-34',
  },
};

// [path, fill, stroke, width]. Color names resolve through robotCoat.
const ears = {
  pods: [
    [box(-20, -38.6, 4.1, 11.8, 2), 'accentDark', 'edge', 0.5],
    [oval(17.5, -32.9, 4.05, 6.95), 'accentDeep', 'edge', 0.8],
    [oval(18.8, -33.2, 3.4, 6.1), 'accent'],
    [oval(19.7, -33, 1.7, 3.3), 'accentLight'],
  ],
  cups: [
    ['band', null, 'dark', 3.5],
    ['band', null, 'trim', 1.9],
    [box(-21.4, -39.6, 5.2, 14, 2.4), 'trimDark', 'edge', 0.7],
    [oval(17.8, -32.4, 4.6, 8), 'dark'],
    [oval(19, -32.6, 3.7, 7.1), 'trim', 'edge', 0.5],
    [oval(19.8, -32.6, 1.8, 3.9), 'trimLight'],
  ],
  bolts: [
    [box(-21, -35.6, 3.8, 6, 1), 'side', 'edge', 0.6],
    [box(16.6, -36.6, 4.4, 7.6, 1.2), 'side', 'edge', 0.7],
    [box(20, -35.2, 2.4, 4.8, 0.9), 'trim', 'edge', 0.6],
  ],
  fins: [
    ['M-16.8-37.8L-22-43.4V-29.8L-16.8-28Z', 'accentDark', 'edge', 0.7],
    ['M16.6-38.6L22.4-45V-29L16.6-27Z', 'accent', 'edge', 0.8],
    ['M18.4-37.4L20.8-40.2V-31.2L18.4-30.4Z', 'accentLight'],
  ],
};

// Relative to the crown of the head. A status light belongs to every topper.
const toppers = {
  mast: { x: 4, light: [1.4, -5.8, 2.95], parts: [['M0 4L1.4-5.8', null, 'dark', 1.9]] },
  twin: {
    x: 0,
    light: [7, -6.4, 2.4],
    parts: [
      ['M-1 3L-7-6.4M1 3L7-6.4', null, 'dark', 1.7],
      [box(-4.4, -1.4, 8.8, 4, 1.4), 'side', 'edge', 0.6],
      [oval(-7, -6.4, 2.1), 'trim', 'dark', 0.7],
    ],
  },
  coil: {
    x: 1,
    light: [0.4, -6.6, 2.8],
    parts: [['M0 3Q-4 2 0 .9Q4-.2 0-1.3Q-4-2.4 0-3.5Q4-4.6.4-5.4', null, 'dark', 1.5]],
  },
  crown: {
    x: 0,
    light: [0, -1.2, 1.7],
    parts: [
      ['M-7.4 2.4L-8.8-6L-4.2-2.6L0-8L4.2-2.6L8.8-6L7.4 2.4Z', 'gold', 'edge', 0.9],
      [oval(-8.8, -6.4, 1.2), 'trimLight', 'edge', 0.4],
      [oval(8.8, -6.4, 1.2), 'trimLight', 'edge', 0.4],
    ],
  },
  beacon: {
    x: 0,
    light: [0, -1.7, 3.5],
    parts: [[box(-6, -0.2, 12, 3.6, 1.4), 'accent', 'edge', 0.8]],
  },
  sprout: {
    x: 0,
    light: [0.2, -5.4, 1.8],
    parts: [
      ['M0 3Q.7-1 .2-4.6', null, 'stem', 1.7],
      ['M.2-1.6Q-7.8-1.4-8-7.4Q-1.4-7.6.2-1.6Z', 'leaf', 'stem', 0.7],
      ['M.2-1.6Q7.2-.8 8.4-6Q2.2-7.4.2-1.6Z', 'leafDark', 'stem', 0.7],
    ],
  },
};

const bodies = {
  round: [box(-12, -20, 24, 18.75, 6), box(-9, -17, 17, 12, 4)],
  square: [box(-12.6, -20, 25.2, 18.75, 2.4), box(-9.6, -17, 17.8, 12, 1.6)],
  barrel: ['M-9-20H9Q15.4-11 9.6-1.25H-9.6Q-15.4-11-9-20Z', oval(-0.6, -10.8, 9.2, 6.4)],
  wedge: ['M-12.8-20H12.8L12-11L8.6-1.25H-8.6L-12-11Z', 'M-9.8-17H8.6L6.6-5.2H-7.8Z'],
};
const eyes = {
  pill: [3.3, 6.5, 1.65],
  round: [5.1, 5.3, 2.55],
  pixel: [4.2, 4.8, 0.5],
  slit: [2.5, 8, 1.25],
  lens: [3, 3, 1.5],
  visor: [6.6, 4.2, 2.1],
};
export const robotParts = {
  head: Object.keys(heads),
  ears: Object.keys(ears),
  topper: Object.keys(toppers),
  body: Object.keys(bodies),
  eyes: Object.keys(eyes),
  gear: ['none', 'specs', 'cheeks', 'brows'],
  panel: ['dots', 'bars', 'ring', 'grid', 'pulse'],
  palette: palettes.map((_, i) => i),
};

function build(key, choice) {
  const seed = robotHash(key, 97);
  return Object.freeze({
    ...choice,
    seed,
    // Continuous offsets, so no two bots blink, type or wave in step.
    phase: noise(seed, 1),
    tempo: 0.88 + 0.26 * noise(seed, 2),
  });
}
// The studio's own greeter keeps the original character.
const house = build('house', {
  head: 'crt', ears: 'pods', topper: 'mast', body: 'round', eyes: 'pill', gear: 'none', panel: 'dots', palette: 0,
});
const known = new Map();
export function robotTraits(id) {
  if (id == null) return house;
  const key = String(id);
  let bot = known.get(key);
  if (!bot) {
    const choice = {};
    Object.entries(robotParts).forEach(([name, list], i) => {
      choice[name] = list[robotHash(key, i) % list.length];
    });
    // Glasses need a pair of ordinary eyes behind them.
    if (choice.gear === 'specs' && (choice.eyes === 'visor' || choice.eyes === 'lens')) choice.gear = 'brows';
    bot = build(key, choice);
    if (known.size >= 1024) known.clear();
    known.set(key, bot);
  }
  return bot;
}
// A row without a session ID still gets a stable face for its desk.
export const robotFor = ({ id, seat = 0, house: greeter }) =>
  robotTraits(greeter ? null : (id ?? 'seat:' + seat));

// Miniature one-piece helpers. Their enamel is a family color. Everything
// else, including the tiny boots, comes from the child's own stable seed.
export function minionTraits(id,deskId) {
  const bot=robotTraits(id), parent=robotTraits(deskId);
  return Object.freeze({seed:bot.seed,phase:bot.phase,tempo:bot.tempo,palette:parent.palette,trim:bot.palette,
    body:['bean','cube','pebble'][robotHash(id,31)%3],
    hat:['sprout','rotor','helmet','ears'][robotHash(id,32)%4],
    eyes:['round','oval','goggles'][robotHash(id,33)%3]});
}

const tinyHats={
  sprout:[['M0 -9Q0 -14 4 -15',null,'dark',1.6],['M1 -15a3 3 0 1 0 6 0a3 3 0 1 0-6 0','trim','dark',1]],
  rotor:[['M0 -9v-5',null,'dark',1.4],
    ['M0 -14C-11 -20 -12 -11 0 -14C11 -20 12 -11 0 -14','trim','dark',.9]],
  helmet:[['M-10 -6Q-10 -15 0 -15Q10 -15 10 -6L12 -4H-12Z','gold','dark',1],
    ['M0 -15v6M-10 -7H10',null,'trimLight',2]],
  ears:[['M-10 -5Q-16 -16 -5 -10L5 -10Q16 -16 10 -5Z','trim','dark',1.2]],
};
const tinyBodies={
  bean:'M-11 0Q-11 -11 0 -11Q11 -11 11 0Q11 10 0 10Q-11 10 -11 0Z',
  cube:'M-11 -4Q-11 -10 -5 -10H5Q11 -10 11 -4V4Q11 10 5 10H-5Q-11 10 -11 4Z',
  pebble:'M-12 1Q-11 -11 0 -11Q11 -11 12 1Q13 9 0 9Q-13 9 -12 1Z',
};
export function minionLook(bot,night=false) {
  const coat=robotCoat(bot,night), detail=robotCoat({palette:bot.trim},night);
  return {
    coat:{...coat,trim:detail.accentLight},
    hat:tinyHats[bot.hat],
    feet:[['M-8 8Q-10 14 -3 12L-2 8M8 8Q10 14 3 12L2 8','trim','dark',1.4]],
    shell:[[tinyBodies[bot.body],'accent','dark',1.3],
      ['M-9 -4Q-8 -9 0 -9Q8 -9 9 -4','shell'],
      ['M-10 0Q-10 -6 -4 -6H4Q10 -6 10 0Q10 6 4 6H-4Q-10 6 -10 0Z','glassDeep','shell',1.3],
      ['M-3 7.5H3',null,'trim',1.8]],
    arm:[['M-10 2Q-16 3 -13 7Q-10 9 -9 5','shell','dark',1]],
    eye:bot.eyes==='oval' ? 1.85 : 2.5,
  };
}

export function minionPose(bot,mode,now,age,entered,still) {
  const t=still ? 0 : now*bot.tempo+bot.phase*21;
  const running=mode==='typing'||mode==='shell'||mode==='working';
  const scan=mode==='reading'||mode==='thinking';
  const cheer=!still && mode==='complete' && entered && age<1.2;
  return {
    lift:still ? 0 : cheer ? 7*abs(sin(age*PI*2.5))*(1-age/1.2) :
      running ? 2.7*abs(sin(t*7)) : .75*sin(t*3),
    turn:still ? 0 : scan ? .18*sin(t*4) : mode==='failed' ? .1*sin(t*9) : .04*sin(t*3),
    gaze:scan ? 1.4*sin(t*4) : 0,
    hands:running ? 2.2*sin(t*19) : mode==='waiting' ? 2*sin(t*7) : 0,
    bob:sin(t*6),eyes:still || mode==='failed' ? 1 : blinkAt(bot,t+25),
  };
}

export function robotCoat(traits, night = false) {
  const [shell, side, accent, trim, glass, glassDeep] = palettes[traits.palette];
  const dim = night ? 0.88 : 1;
  return {
    shell: tint(shell, dim),
    plate: tint(shell, dim * 0.93),
    side: tint(side, night ? 0.82 : 1),
    sideDark: tint(side, 0.66),
    accent: tint(accent, night ? 0.9 : 1),
    accentDark: tint(accent, 0.78),
    accentDeep: tint(accent, 0.56),
    accentLight: tint(accent, 1.32),
    trim: tint(trim, night ? 0.92 : 1),
    trimDark: tint(trim, 0.76),
    trimLight: tint(trim, 1.3),
    gold: night ? '#d9a13f' : '#edb649',
    leaf: '#86a84c',
    leafDark: '#5f8a45',
    stem: '#42552f',
    blush: '#f0927e',
    glass,
    glassDeep,
    dark: night ? '#1e2330' : '#2b322d',
    edge: '#28211bc2',
  };
}

export function robotShape(traits) {
  const head = heads[traits.head],
    top = toppers[traits.topper],
    [body, plate] = bodies[traits.body];
  return {
    ...head,
    body,
    bodyPlate: plate,
    topper: { ...top, y: head.top },
    ears: ears[traits.ears].map((p) => (p[0] === 'band' ? [head.band, ...p.slice(1)] : p)),
  };
}

// Pose is the host's session status and always wins. Activity only refines a
// running or finished turn. Missing detail stays neutral, never a guess.
const running = new Set(['thinking', 'typing', 'reading', 'shell']);
export function robotMode({ v, pose = v, activity, unknown } = {}) {
  if (unknown || pose == null) return 'offline';
  if (pose === 1) return 'waiting';
  if (pose === 3) return 'failed';
  if (pose === 2) return activity === 'complete' ? 'complete' : 'idle';
  return running.has(activity) ? activity : 'working';
}
export const robotTone = {
  thinking: '#8ce9ff',
  typing: '#61f5ba',
  reading: '#a9f0a0',
  shell: '#7df3d2',
  working: '#61f5ba',
  waiting: '#ffc45b',
  failed: '#ff7064',
  complete: '#d2ee9a',
  idle: '#a5c7eb',
  offline: '#c3c6c3',
};

export const restMood = {
  thinking: 'think',
  typing: 'focus',
  reading: 'read',
  shell: 'focus',
  working: 'open',
  waiting: 'wide',
  failed: 'cross',
  complete: 'happy',
  idle: 'sleepy',
  offline: 'flat',
};
const moods = {
  open: [1, 1], think: [1, 0.92], focus: [1.08, 0.74], read: [1, 0.84], wide: [1.24, 1.2], relax: [1.02, 0.64],
};
// Face marks around the two eye centers at -8 and 2.9, on a line at -32.2.
//   ['box', x, y, w, h, r, alpha]   ['ring', x, y, r, width]
//   ['curve', x, y, cx, cy, x2, y2, width]
export function robotFace(traits, mood, x = 0, y = 0, open = 1) {
  const marks = [],
    style = traits.eyes,
    cy = -32.2 + y;
  const size = moods[mood];
  if (style === 'visor') marks.push(['box', -13, -35.6, 21, 6.8, 3.4, 0.2]);
  for (const base of [-8, 2.9]) {
    const cx = base + x;
    if (mood === 'cross') {
      marks.push(['curve', cx - 2.6, cy - 2.8, cx, cy, cx + 2.6, cy + 2.8, 1.85]);
      marks.push(['curve', cx + 2.6, cy - 2.8, cx, cy, cx - 2.6, cy + 2.8, 1.85]);
    } else if (mood === 'happy') marks.push(['curve', cx - 2.9, cy + 1, cx, cy - 4.2, cx + 2.9, cy + 1, 2.1]);
    else if (mood === 'sleepy') marks.push(['curve', cx - 2.9, cy, cx, cy + 2.5, cx + 2.9, cy, 1.9]);
    else if (mood === 'flat') marks.push(['curve', cx - 2.4, cy, cx, cy, cx + 2.4, cy, 1.9]);
    else {
      const [w, h, r] = eyes[style],
        sx = size?.[0] ?? 1,
        sy = (size?.[1] ?? 1) * open;
      if (style === 'visor') {
        // One continuous visor with a single light traveling along it.
        if (base < 0) marks.push(['box', -2.5 + x * 2.6 - (w * sx) / 2, cy - (h * sy) / 2, w * sx, max(0.9, h * sy), min(r, max(0.4, (h * sy) / 2)), 1]);
        continue;
      }
      if (style === 'lens') {
        if (open < 0.4) {
          marks.push(['curve', cx - 2.8, cy, cx, cy, cx + 2.8, cy, 1.5]);
          continue;
        }
        marks.push(['ring', base + x * 0.4, cy, 3.6 * min(1.12, sx), 1.25]);
      }
      const hh = max(0.9, h * sy),
        ww = w * sx;
      marks.push(['box', cx - ww / 2, cy - hh / 2, ww, hh, min(r, ww / 2, hh / 2), 1]);
    }
  }
  return marks;
}
// Marks outside the status color: [path, role, width, alpha]. Null width fills.
export function robotGear(traits, mood) {
  if (traits.gear === 'specs')
    return [
      [box(-13.4, -37.8, 10.4, 11, 4), 'gold', 1.05, 1],
      [box(-2.2, -37.8, 10.4, 11, 4), 'gold', 1.05, 1],
      ['M-3-33.4h.8M8.2-33.8L12.6-35', 'gold', 1.05, 1],
    ];
  if (traits.gear === 'cheeks')
    return [
      [oval(-11.4, -27.3, 1.9, 1.1), 'blush', null, 0.7],
      [oval(6.7, -27.3, 1.9, 1.1), 'blush', null, 0.7],
    ];
  if (traits.gear === 'brows') {
    const lift = { cross: 1.4, think: -1.1, wide: -0.9, focus: 0.8 }[mood] ?? 0;
    return [
      [`M-10.2 ${-38.4 - lift * 0.5}L-6 ${-38.4 + lift}`, 'shell', 1.3, 0.85],
      [`M.9 ${-38.4 + (mood === 'think' ? -lift : lift)}L5.1 ${-38.4 - lift * 0.5}`, 'shell', 1.3, 0.85],
    ];
  }
  return [];
}

// Irregular but repeatable blinks. Returns how far the eyes are open.
export function blinkAt(traits, life) {
  const period = 3 + traits.phase * 1.7,
    n = floor(life / period),
    u = life - n * period;
  const at = 0.4 + noise(traits.seed, n) * (period - 1.1);
  const close = (d) => (d > 0 && d < 0.18 ? sin((PI * d) / 0.18) : 0);
  const twice = noise(traits.seed, n + 5000) > 0.78 ? close(u - at - 0.3) : 0;
  return 1 - 0.9 * max(close(u - at), twice);
}
// Quick eye movements between long rests. Both axes stay within -1…1.
export function gazeAt(traits, life) {
  const period = 2.1 + traits.phase * 1.5,
    n = floor(life / period);
  const spot = (i) =>
    noise(traits.seed, i + 900) < 0.42
      ? [0, 0]
      : [noise(traits.seed, i + 1700) * 2 - 1, (noise(traits.seed, i + 2600) - 0.5) * 1.1];
  const a = spot(n - 1),
    b = spot(n),
    k = ease(life - n * period, 0, 0.17);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}
// A resting bot alternates between looking about, dozing and stretching.
export function idleAt(traits, life) {
  const period = 8 + traits.phase * 4.5,
    n = floor(life / period),
    u = life - n * period,
    roll = noise(traits.seed, n + 300);
  if (roll < 0.34)
    return { act: 'glance', amount: ease(u, 0.8, 1.2) * (1 - ease(u, 3.6, 4.1)), side: roll < 0.17 ? -1 : 1 };
  if (roll < 0.66) {
    const end = period - 0.9;
    // The head sinks in small steps, then snaps back up.
    const sink = ease(u, 1.1, 3.9) * (1 - 0.16 * abs(sin(u * 1.4)));
    return { act: 'nod', amount: sink * (1 - ease(u, end - 0.28, end)), side: 0 };
  }
  if (roll < 0.86) return { act: 'stretch', amount: ease(u, 1.2, 2) * (1 - ease(u, 3.9, 4.7)), side: 0 };
  return { act: 'rest', amount: 0, side: 0 };
}
// A fault jolts briefly, then the bot spends a while scratching its head.
// Well under three pulses a second, and never a full-face flash.
export function faultAt(traits, life) {
  const period = 5 + traits.phase * 1.6,
    u = life - floor(life / period) * period;
  const glitch = u < 0.42 ? sin((PI * u) / 0.42) : 0;
  return { glitch, side: floor(life / period) & 1 ? 1 : -1, scratch: ease(u, 0.9, 1.35) * (1 - ease(u, 3.5, 3.95)) };
}
// Only a turn seen finishing is celebrated. Opening a room stays calm.
export const cheerLength = 2.6;
export function cheerAt(age, entered) {
  return entered && age < cheerLength ? ease(age, 0, 0.22) * (1 - ease(age, cheerLength - 0.6, cheerLength)) : 0;
}
