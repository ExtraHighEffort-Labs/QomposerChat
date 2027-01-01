// A desk uses the same index for painting, hit testing and the chat portrait.
// The layout adapts to the space left beside the rails. Keep two rows,
// with roughly 180 CSS pixels per column and a bounded canvas on large screens.
export const illustratedLimit = 48;
const minDesks = 4, maxDesks = 16;
export const floorCapacity = (width) => Math.max(minDesks, Math.min(maxDesks, 1 + Math.floor(width / 90)));
export const floorNumber = (index, capacity) => Math.floor(index / capacity) + 1;

export const enamel = [
  '#388b84',
  '#db7231',
  '#dc9f24',
  '#7f83d5',
  '#bf5160',
  '#4d8dc4',
  '#7e9f48',
  '#c36c9d',
  '#478990',
  '#8d74b6',
  '#ce844b',
  '#558464',
  '#946445',
  '#c9573c',
  '#4a9bc6',
  '#b79135',
];
export function floorPlan(n, capacity = minDesks) {
  if (!Number.isInteger(n) || n < 0 || n > illustratedLimit) return null;
  if (!Number.isInteger(capacity) || capacity < minDesks || capacity > maxDesks) return null;
  // Bases are the front tips of the isometric slabs. Each level grows down,
  // so adding a floor never changes the order or positions on a full level.
  const first = Math.min(n, capacity);
  const back = Math.max(2, Math.floor(first / 2));
  const span = (back - 2) * 160;
  const center = 360 + span / 2;
  const bases = [];
  // Keep the original two monitor rigs at the ends of the back row.
  const seats = [
    { x: 280, y: 244, d: 1 },
    { x: 440 + span, y: 244, d: -1 },
  ];
  function row(count, y) {
    for (let column = 0; column < count; column++) {
      const x = center + (column - (count - 1) / 2) * 160;
      seats.push({ x, y, d: x <= center ? -1 : 1 });
    }
  }
  if (n <= 3) {
    row(1, 306);
    bases.push(399);
  } else {
    row(back - 2, 244);
    row(first - back, 372);
    bases.push(first % 2 ? 508 : 474);
  }
  for (let start = capacity; start < n; start += capacity) {
    const count = Math.min(capacity, n - start);
    const above = bases.at(-1);
    if (count <= Math.max(3, Math.ceil(capacity / 2))) {
      row(count, above + 112);
      bases.push(above + 248);
    } else {
      // Desks under the flat middle beam need clearance for status signals.
      const rear = above + (span ? 96 : 80);
      const front = Math.ceil(count / 2);
      row(count - front, rear);
      row(front, rear + 128);
      bases.push(rear + 128 + (front > back ? 136 : 102));
    }
  }
  const grow = bases.at(-1) - 399;
  return { seats, bases, span, grow, height: 448 + grow, width: 538 + span };
}

// A strip has two fixed wings and one row of desks per floor. Give the
// middle desks one bay each, plus at most one spare. Stacking more floors
// must never lengthen the window behind an already full row.
const stripWings = 538, bayWidth = 160, firstFloorHeight = 449;
// Matches the dock's 24px controls, 4px top inset and 228px label plus gutter.
const toolbarHeight = 28, toolbarSide = 240;

function fitBays(desks, screenBays) {
  const teamBays = desks <= 1 ? 1 : Math.max(2, desks - 1);
  return Math.max(1, desks - 2, Math.min(screenBays, teamBays));
}

export function stripBays(count, capacity, width, height) {
  // Fit the first floor, leaving a zoom button's clearance on both sides.
  // If even the occupied bays can't fit, roomSize scales the entire room.
  const scale = Math.max(1, height - toolbarHeight) / firstFloorHeight;
  const screenBays = Math.floor(((width - 2 * 56) / scale - stripWings) / bayWidth);
  return fitBays(Math.min(count, capacity), screenBays);
}

// The end desks keep their monitors and all moving parts use the same scale.
export function studioStrip(count, capacity, bays) {
  if (!Number.isInteger(count) || count<0 || count>illustratedLimit ||
      !Number.isInteger(capacity) || capacity<minDesks || capacity>maxDesks ||
      !Number.isInteger(bays) || bays<0) return null;
  const first=Math.min(count,capacity);
  const span=bayWidth*fitBays(first,bays);
  const seats=[{x:280,y:244,d:1},{x:440+span,y:244,d:-1}];
  const bases=[400];
  const row=(n,y)=>{
    for (let i=0;i<n;i++) {
      const x=280+(160+span)*(i+1)/(n+1);
      seats.push({x,y,d:x<=360+span/2?-1:1});
    }
  };
  row(Math.max(1,first-2),244);
  for (let start=capacity;start<count;start+=capacity) {
    const above=bases.at(-1);
    row(Math.min(count-start,capacity),above+112);
    bases.push(above+248);
  }
  const grow=bases.at(-1)-399;
  const gaps = Math.max(first <= 1 ? 1 : 2, first - 1, count > capacity ? Math.min(capacity, count - capacity) + 1 : 0);
  const spacing = (bayWidth + span) / gaps;
  return {seats,bases,span,grow,width:stripWings+span,height:448+grow,strip:true,spacing};
}

export function roomSize(plan, width, height, zoomed, helpers=false) {
  const across = width / plan.width;
  // Fit either between the floating controls or underneath them, whichever
  // gives the larger picture. No breakpoint jump as another desk arrives.
  const clearance = plan.strip ? Math.max(
    (width - 2 * toolbarSide) / plan.width,
    Math.max(1, height - toolbarHeight) / plan.height,
  ) : Infinity;
  const fit = Math.min(across, height / plan.height, clearance);
  const zoom = Math.max(1.04, fit * 1.66);
  const fitWidth = plan.bases.length > 1 && across >= Math.max(0.53, fit * 1.15);
  const scale = zoomed ? Math.max(helpers ? .84 : 0,fitWidth ? Math.min(across, zoom) : zoom) : fit;
  const hit = Math.min(60, Math.max(44, scale * 62));
  return {
    width: scale * plan.width,
    height: scale * plan.height,
    scale,
    hit,
    // Two full rows have 128 units between their centers. In the small
    // studio the front chair is closer to the two monitors.
    overview: !zoomed && (scale < (plan.strip ? Math.max(44 / plan.spacing,44/248) : plan.grow ? 44 / 128 : 0.53) ||
      (helpers && (plan.strip ? scale<.24 || (plan.bases.length>1 && scale<.31) : scale<.62))),
  };
}
export function seatNumber(index) {
  return index < 3 ? ([2, 0, 1][index] ?? 2) : index;
}
export function deskPoint({ x, y }, plan) {
  return {
    left: (100 * (x - 91)) / plan.width + '%',
    top: (100 * (y - 31)) / plan.height + '%',
  };
}

// Artwork and DOM buttons share centers in the foreground canvas. Leave
// actual CSS-pixel gaps even when a very wide room shrinks to a thin strip.
export function minionSpots(plan, size, items) {
  if (size.overview || !items.some(row=>row.minions?.length)) return [];
  const {scale,hit}=size;
  const diameter=Math.max(24,Math.min(40,scale*36));
  const radius=diameter/2, pitch=Math.max(diameter+2,scale*36);
  const occupied=items.map((_,i)=>{
    const {x,y}=plan.seats[seatNumber(i)];
    return {x:x*scale,y:(y-31)*scale,r:hit/2};
  });
  if (scale>=0.62) occupied.push({x:242*scale,y:279*scale,r:hit/2});
  const spots=[],clusters=[];
  for (const [i,parent] of items.entries()) {
    if (!parent.minions?.length) continue;
    const seat=seatNumber(i), center=occupied[i];
    const rise=Math.max(center.r+radius+3,scale*70);
    const slots=[], needed=Math.min(4,parent.minions.length);
    // Try a little arc in front first, then the sides of the desk, then
    // behind it on tight staggered floors. Reserve the last spot for +N.
    const candidates=needed===2 ? [-.5,.5,0,-1,1] : needed===4 ? [-.5,.5,-1.5,1.5,0] : [0,-1,1];
    const options=[
      ...candidates.map(k=>[k*pitch,rise+Math.max(0,1-Math.abs(k))*6*scale]),
      [-rise,0],[rise,0],[0,-rise],[-pitch,-rise],[pitch,-rise],
    ];
    clusters.push({slots,needed,parent,seat,center,options});
  }
  // Deal out places in rounds so a large family cannot occupy a neighbor's
  // only available spot. The same layout protects the cat and the zoom button.
  for (let round=0;round<4;round++) for (const {slots,needed,center,options} of clusters) {
    if (slots.length===needed) continue;
    while (options.length) {
      const [dx,dy]=options.shift();
      const x=center.x+dx, y=center.y+dy;
      if (x<117*scale+radius || x>(91+plan.width-26)*scale-radius ||
          y<99*scale+radius || y>size.height-radius-3 ||
          (x>size.width+91*scale-radius-56 && y>size.height-radius-48) ||
          occupied.some(other=>Math.hypot(x-other.x,y-other.y)<other.r+radius+1)) continue;
      const point={x,y,r:radius};
      occupied.push(point);
      slots.push(point);
      break;
    }
  }
  for (const {slots,needed,parent,seat} of clusters) {
    const overflow=parent.minions.length>3 || slots.length<needed;
    slots.sort((a,b)=>a.x-b.x).forEach(({x,y},j)=>{
      const extra=overflow && j===slots.length-1 ? parent.minions.length-j : 0;
      spots.push({x:x/scale,y:y/scale,seat,parent,diameter,extra,
        row:extra ? null : parent.minions[j],scale:Math.max(1,Math.min(1.6,0.61/scale))});
    });
  }
  return spots;
}

// One compact row per floor. Wrap whole rows into columns for large archives.
export function archivePlan(count, width, height, capacity) {
  const floors = Math.ceil(count / capacity);
  const units = capacity + 2;
  const cols = Math.max(1, Math.round(Math.sqrt((floors * width) / (Math.max(1, height) * units))));
  const rows = Math.ceil(floors / cols);
  const step = Math.min(width / (cols * units), height / rows);
  const left = (width - step * cols * units) / 2;
  const top = (height - step * rows) / 2;
  const clamp = (n, limit) => Math.max(0, Math.min(limit - 1, Math.floor(n)));
  return {
    floors,
    step,
    origin: (i) => [left + (i % cols) * units * step, top + Math.floor(i / cols) * step],
    locate(x, y) {
      const column = clamp((x - left) / (step * units), cols);
      return Math.min(floors - 1, clamp((y - top) / step, rows) * cols + column);
    },
  };
}
