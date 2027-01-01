import { enamel, floorPlan } from './studio-floor.js';
import {
  blinkAt,
  cheerAt,
  cheerLength,
  faultAt,
  gazeAt,
  idleAt,
  minionLook,
  minionPose,
  minionTraits,
  restMood,
  robotCoat,
  robotFace,
  robotFor,
  robotGear,
  robotMode,
  robotShape,
  robotTone,
} from './studio-robot.js';

// The side walls keep their original projection. Extra desk columns insert
// a straight span between them. The portrait still uses a 100 × 80 canvas.
// Only the small transparent foreground is updated during animation.
export function createStudioArt({
  canvas,
  surface,
  stage,
  night = false,
  alt = false,
  plan = floorPlan(3),
  palette = 0,
  thumbnail = false,
}) {
  const span = plan.span,
    W = 720 + span,
    H = plan.height,
    grow = plan.grow,
    // The small room has a low coffee table. Larger rooms use the same
    // laptop and chair rig for every desk in front of the two monitors.
    firstLaptop = grow ? 2 : 3,
    S = stage ? 3 : thumbnail || H > 1000 || W * H > 1250000 ? 1 : 2;
  const { PI, abs, sin, cos, floor, round, max, min } = Math;
  const panels = [],
    seats = [];
  let c;
  let seed = 1475;
  function rand() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const pick = (a) => a[floor(rand() * a.length)];
  const U = 24.7,
    V = 11.95,
    Z = 27.8;
  let offset = 0;
  const P = (x, y, z = 0) => [360 + offset + U * (x - y), 160 + V * (x + y) - Z * z];
  const Path = (arr, cl = false) => {
    c.beginPath();
    for (const p of arr) c.lineTo(...p);
    if (cl) c.closePath();
  };
  function fill(color, stroke, sw = 0.5) {
    if (color) {
      c.fillStyle = color;
      c.fill();
    }
    if (stroke) {
      c.strokeStyle = stroke;
      c.lineWidth = sw;
      c.stroke();
    }
  }
  function poly(arr, col, stroke, sw) {
    Path(arr, true);
    fill(col, stroke, sw);
  }
  function line(arr, col, width = 1) {
    Path(arr);
    fill(null, col, width);
  }
  function ln(arr, col, width) {
    line(
      arr.map((p) => P(...p)),
      col,
      width,
    );
  }
  function rect(x, y, w, h, col) {
    c.fillStyle = col;
    c.fillRect(x, y, w, h);
  }
  function roundRect(x, y, w, h, r, col, s, sw) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    fill(col, s, sw);
  }
  function ellipse(x, y, rx, ry, col, angle = 0, stroke, sw) {
    c.beginPath();
    c.ellipse(x, y, rx, ry, angle, 0, 2 * PI);
    fill(col, stroke, sw);
  }
  function dot(x, y, r, col) {
    ellipse(x, y, r, r, col);
  }
  function grad(x, y, u, v, ...cols) {
    let g = c.createLinearGradient(x, y, u, v);
    cols.forEach((col, i) => g.addColorStop(i / (cols.length - 1), col));
    return g;
  }
  function glow(x, y, w, h, col, alpha = 0.5, a = 0) {
    c.save();
    c.translate(x, y);
    c.rotate(a);
    c.scale(w, h);
    let g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, col);
    g.addColorStop(0.48, col + '70');
    g.addColorStop(1, col + '00');
    c.globalAlpha *= alpha;
    rect(-1, -1, 2, 2, g);
    c.restore();
  }
  const shade = (hex, n) => {
    const v = parseInt(hex.slice(1), 16);
    return 'rgb(' + [v >> 16, (v >> 8) & 255, v & 255].map((q) => max(0, min(255, round(q * n)))) + ')';
  };
  function face(arr, col, s, sw) {
    poly(
      arr.map((p) => P(...p)),
      col,
      s,
      sw,
    );
  }
  function slab(x, y, z, w, d, col, s, sw) {
    face(
      [
        [x, y, z],
        [x + w, y, z],
        [x + w, y + d, z],
        [x, y + d, z],
      ],
      col,
      s,
      sw,
    );
  }
  function box(x, y, z, w, d, h, col, edge = false) {
    const A = P(x, y + d, z + h),
      B = P(x + w, y + d, z + h),
      D = P(x + w, y, z + h),
      F = P(x + w, y + d, z),
      C = P(x, y, z + h);
    const a = Array.isArray(col) ? col : [shade(col, 1.15), shade(col, 0.92), shade(col, 0.74)];
    poly([A, B, F, P(x, y + d, z)], a[1]);
    poly([B, D, P(x + w, y, z), F], a[2]);
    poly([C, A, B, D], a[0]);
    if (edge) {
      line([A, B, D], typeof edge === 'string' ? edge : '#fff4d593', 0.65);
      line([B, F], '#42271432', 0.5);
    }
  }
  function plane(x, y, z, side, w, h, fn) {
    const a = P(x, y, z);
    c.save();
    if (side === 'left') c.transform(U / 27, -V / 27, 0, Z / 27, ...a);
    else if (side === 'right') c.transform(U / 27, V / 27, 0, Z / 27, ...a);
    else c.transform(U / 27, V / 27, -U / 27, V / 27, ...a);
    c.beginPath();
    c.rect(0, 0, w * 27, h * 27);
    c.clip();
    fn(w * 27, h * 27);
    c.restore();
  }
  const shadow = (x, y, z, w, h, alpha = 0.5, a = 0) => glow(...P(x, y, z), w, h, '#311f18', alpha, a);
  function softRect(x, y, z, w, d, b = 0.15, amount = 0.26) {
    for (let j = 0; j < 9; j++) {
      let k = (b * (j + 1)) / 9;
      slab(
        x - k + 0.05,
        y - k + 0.05,
        z,
        w + 2 * k,
        d + 2 * k,
        'rgba(44,24,17,' + (amount * (1 - j / 11)) / 5 + ')',
      );
    }
  }
  function cylinder(x, y, z, r, h, col, r2 = r, top = shade(col, 1.15)) {
    let [a, b] = P(x, y, z),
      q = r * 33,
      k = r2 * 33,
      l = b - Z * h;
    ellipse(a, b, q, q * 0.482, shade(col, 0.68));
    poly(
      [
        [a - q, b],
        [a - k, l],
        [a + k, l],
        [a + q, b],
      ],
      grad(a - max(q, k), b, a + max(q, k), b, shade(col, 0.8), shade(col, 1.1), col, shade(col, 0.65)),
    );
    ellipse(a, l, k, k * 0.482, top);
  }
  const cream = '#f3e6c9',
    oak = '#ba7650',
    brass = '#c58a4c',
    dark = '#283935',
    iron = '#24302f',
    wheat = '#eab452',
    pine = '#254e43',
    sienna = '#b64d2b';
  const paint = palette === 2 ? '#864b43' : palette === 3 ? '#565183' : alt ? '#405f72' : '#396456';
  const volumes = [
    '#423b30',
    '#ae4828',
    '#d29d4d',
    '#f3d9ae',
    '#78815c',
    '#35736a',
    '#94482c',
    '#e8ac6a',
    '#b8c292',
    '#3d5860',
  ];
  const woods = alt
    ? ['#bf9066', '#c2916b', '#b68862', '#d5ae85', '#c69b72']
    : ['#c68954', '#c48755', '#cb905e', '#d49c64', '#dba66e', '#cd9059', '#c78c59'];
  const lamps = [];
  function furnish() {
    canvas.width = W * S;
    canvas.height = H * S;
    c = canvas.getContext('2d', { willReadFrequently: true });
    c.scale(S, S);
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.save();
    c.translate(0, grow);
    // Stretch only the shadow under the building. The visible timber edges
    // follow the outline of the floor, including its horizontal middle.
    if (span) {
      c.translate(107, 0);
      c.scale(1 + span / 506, 1);
      c.translate(-107, 0);
    }
    glow(355, 335, 268, 97, '#3c3025', night ? 0.6 : 0.23);
    for (let j = 0; j < 26; j++) {
      let a = j * 0.034;
      slab(
        -0.23 - a,
        -0.23 - a,
        -0.71 - j * 0.019,
        10.23 + 2 * a,
        10.23 + 2 * a,
        'rgba(36,31,19,' + 0.026 * (1 - j / 26) + ')',
      );
    }
    box(-0.24, -0.24, -0.61, 10.24, 10.24, 0.54, ['#b29166', '#926445', '#684735'], true);
    box(-0.24, -0.24, -0.46, 10.24, 10.24, 0.34, ['#906c4b', '#b88459', '#8c5c40'], true);
    box(-0.24, -0.24, -0.14, 10.24, 10.24, 0.14, ['#81513b', '#e7b37b', '#c78c54'], true);
    box(-0.24, -0.24, -0.53, 10.24, 10.24, 0.064, '#67503a');
    for (let i = 0; i < 3; i++) {
      let z = -0.44 + 0.1 * i;
      ln(
        [
          [-0.15, 10, z],
          [10, 10, z],
          [10, -0.1, z],
        ],
        '#53342033',
        0.54,
      );
    }
    c.restore();

    if (grow) {
      // A continuous plank texture under the cutaway walls and floor edges.
      const L = 107.07,
        R = 612.93 + span,
        bt = 276.64,
        B = 399;
      if (span) {
        const edge = [[L, bt + grow], [360, B + grow], [360 + span, B + grow], [R, bt + grow]];
        for (const [drop, color] of [[21, '#46261236'], [17, '#633b28'], [14, '#975e39'], [4, '#dca167']]) {
          poly([...edge, ...edge.map(([x, y]) => [x, y + drop]).reverse()], color);
        }
      }
      c.save();
      const side = (x, d) => {
        poly(
          [
            [x, bt - 1],
            [x + 6 * d, bt + 1],
            [x + 6 * d, bt + grow + 2],
            [x, bt + grow + 1],
          ],
          '#ab6a3a',
        );
        for (let j = 0; j < 4; j++)
          rect(x + 2 * d, bt + j * 5.3, 2, grow + 1, ['#edbb7f', '#ad7647', '#6f4329', '#b98755'][j]);
      };
      side(L, 1);
      side(R, -1);
      const rear = span ? [[360, 154], [360 + span, 154]] : [[360, B - 0.8]];
      Path([[L, bt - 0.5], ...rear, [R, bt - 0.5], [R, bt + grow],
        [360 + span, B + grow], [360, B + grow], [L, bt + grow]], true);
      c.clip();
      rect(L, 154, R - L, grow + 250, '#a96840');
      for (let j = -29 - Math.ceil((span * V) / U / 10); j < Math.ceil(grow / 10) + 12; j++) {
        const fy = B + 10 * j;
        let xx = 95 - Math.abs(j % 3) * 43;
        while (xx < R) {
          const next = xx + 77 + rand() * 95;
          const ty = (u) => fy + ((u - 360) * V) / U;
          const col = pick(woods);
          poly(
            [
              [xx, ty(xx)],
              [next, ty(next)],
              [next, ty(next) + 10],
              [xx, ty(xx) + 10],
            ],
            col,
            '#865127',
            0.58,
          );
          line(
            [
              [xx, ty(xx) + 0.65],
              [next, ty(next) + 0.65],
            ],
            '#ffe0b699',
            0.65,
          );
          for (let k = 0; k < 6; k++) {
            const dx = xx + rand() * (next - xx) * 0.9,
              ex = dx + rand() * (next - dx),
              sy = 1 + rand() * 8;
            line(
              [
                [dx, ty(dx) + sy],
                [ex, ty(ex) + sy],
              ],
              pick(['#69391d42', '#ffdb943f', '#623d142b']),
              0.37,
            );
          }
          xx = next;
        }
      }
      rect(L, 154, R - L, grow + 250, grad(110, bt, R, B + grow, '#82452205', '#b064301e', '#5733195c'));
      if (span) rect(L, 154, R - L, 164, grad(0, 154, 0, 318, '#311b0cac', '#603b1b55', '#e7b25800'));
      c.restore();
      for (const x of [L + 3, R - 3]) {
        rect(x - 3, bt, 6, grow, '#93552d');
        rect(x - 2, bt, 3.3, grow, '#dda16b');
        rect(x - 2, bt, 1, grow, '#fdce91');
      }
    }

    // The wider plan already painted planks all the way to the back wall.
    for (let j = 0; !span && j < 28; j++) {
      const d = 10 / 28;
      let at = 0;
      while (at < 9.999) {
        let w = min(10 - at, at === 0 ? rand() * 2.6 + 0.38 : rand() * 2 + 2.75),
          y = j * d,
          wood = pick(woods);
        slab(at, y, 0, w, d, wood, '#83512e', 0.44);
        ln(
          [
            [at, y + 0.019],
            [at + w, y + 0.019],
          ],
          '#fce2ae80',
          0.52,
        );
        for (let t = 0; t < 8; t++) {
          let p = at + rand() * 0.9 * w,
            q = y + rand() * d;
          ln(
            [
              [p, q, 0],
              [min(at + w, p + rand() * 1.3), q, 0],
            ],
            pick(['#73452b28', '#fce5be38', '#6a441923']),
            0.25 + rand() * 0.34,
          );
        }
        at += w;
      }
    }
    if (!span) slab(0, 0, 0, 10, 10, grad(295, 165, 395, 396, '#311b0cac', '#603b1b55', '#e7b25817', '#ffe2a121'));
    box(-0.24, -0.24, 0, 0.24, 10.24, 5, ['#e2cb9d', '#b39468', '#afa47f'], true);
    plane(0, 10, 5, 'left', 10, 5, (w, h) => {
      rect(0, 0, w, h, grad(0, 0, w, h, '#e0c497', '#e5d3ac', '#968d67'));
      for (let i = 0; i < w; i += 18) {
        rect(i, 0, 0.6, h, '#5c421f45');
        rect(i + 1, 0, 1, h, '#fff1c541');
      }
      rect(0, 88, w, 60, '#74593d48');
    });
    offset = span;
    box(-0.24, -0.24, 0, 10.24, 0.24, 5, ['#e4d4b6', '#b0a990', '#927a5b'], true);
    plane(0, 0, 5, 'right', 10, 5, (w, h) => {
      rect(0, 0, w, h, grad(0, 0, w, h, shade(paint, 0.66), paint, shade(paint, 1.22)));
      for (let i = 0; i < w; i += 15) {
        rect(i, 0, 0.8, h, '#081e1c45');
        rect(i + 1.1, 0, 0.7, h, '#d8eec32a');
      }
      for (let i = 0; i < 180; i++) {
        const x = rand() * w,
          y = rand() * h;
        rect(x, y, 0.4, rand() * 16, pick(['#20312918', '#e5ebcb0f']));
      }
      rect(0, 0, w, 14, grad(0, 0, 0, 14, '#29160550', '#29160500'));
    });
    box(-0.25, -0.26, 4.95, 10.28, 0.33, 0.105, '#b58150', true);
    box(9.8, -0.26, 0.01, 0.23, 0.33, 4.94, '#975e3d', true);
    box(0.02, 0.02, 0, 9.77, 0.1, 0.26, '#805035', true);
    for (let i = 0; i < 13; i++) slab(0, 0, 0, 10, i * 0.057, '#3821110a');
    offset = 0;
    box(-0.26, -0.25, 4.95, 0.33, 10.28, 0.105, '#ab7949', true);
    box(-0.26, 9.81, 0.01, 0.33, 0.22, 4.94, '#995a37', true);
    box(-0.02, -0.02, 0, 0.16, 0.16, 5, '#8b5534');
    box(0.02, 0.02, 0, 0.1, 9.8, 0.26, '#905d40', true);
    box(0.02, 0.25, 1.23, 0.12, 9.54, 0.12, oak, true);
    for (let i = 0; i < 13; i++) slab(0, 0, 0, i * 0.057, 10, '#3821110a');
    function hills(w, h, sunlight = !span) {
      rect(
        0,
        0,
        w,
        h,
        night
          ? grad(0, 0, 0, h, '#142338', '#365576', '#bd8272')
          : grad(0, 0, 0, h, '#7cbbbf', '#fee4b4', '#fff4c3'),
      );
      if (night) for (let j = 0; j < 75; j++) dot(rand() * w, rand() * 47, rand() * 0.6, '#fffbd6bb');
      if (sunlight) {
        const sx = w > 220 ? w * 0.64 : alt ? 75 : min(w * 0.72, 143);
        glow(sx, 22, 40, 40, night ? '#bcdbe9' : '#ffe39e', 0.68);
        dot(sx, 22, night ? 6 : 10, night ? '#f4f4e9' : '#fffad5');
      }
      if (!night)
        for (let j = 0; j < 20; j++) {
          let a = rand() * w,
            b = 10 + rand() * 23;
          ellipse(a, b, rand() * 23, rand() * 1.3, '#fff7d770');
        }
      if (alt) {
        for (let j = 0; j < 4; j++) {
          let x = -5;
          while (x < w) {
            let a = 4 + rand() * 9,
              b = h * (0.35 + rand() * 0.35) + j * 5;
            rect(
              x,
              b,
              a,
              h,
              night
                ? ['#33485d', '#284456', '#243847', '#182637'][j]
                : ['#b99986', '#94807b', '#696f6b', '#465c59'][j],
            );
            if (rand() > 0.67) rect(x + a / 2, b - 5, 0.6, 5, '#344f59');
            for (let t = x + 1; t < x + a - 1; t += 2)
              for (let m = b + 2; m < h; m += 3)
                rect(t, m, 1, 1.5, night ? (rand() < 0.23 ? '#fad693' : '#ffffff19') : '#f9e4b74d');
            x += a - 0.1;
          }
        }
        return;
      }
      for (let j = 0; j < 4; j++) {
        let col = (
            night
              ? ['#495266', '#34485a', '#23384b', '#162f3c']
              : ['#b5b794', '#869e82', '#547e6b', '#315e54']
          )[j],
          a = rand() * 10,
          pts = [];
        for (let t = -2; t < w + 3; t++) {
          let y = 35 + j * 10 + sin(t * 0.049 + a) * 7 + sin(t * 0.106 + a) * 3 + rand() * 1.5;
          pts.push([t, y]);
          if (j > 1 && rand() > 0.54) {
            let h1 = rand() ** 2 * (j === 3 ? 16 : 7);
            poly(
              [
                [t - 2, y + 2],
                [t, y - h1],
                [t + 2, y + 2],
              ],
              col,
            );
          }
        }
        poly([...pts, [w, h], [0, h]], col);
      }
      for (let j = 0; j < 4; j++) {
        let x = rand() * w,
          y = 8 + rand() * 17;
        line(
          [
            [x - 2, y - 1],
            [x, y],
            [x + 2, y - 1.4],
          ],
          '#396055',
          0.55,
        );
      }
    }
    const beads = [];
    if (span) {
      // A continuous picture window between the angled walls. Use real
      // additional panes so both the scenery and the frames stay in scale.
      c.save();
      c.translate(360, 0);
      rect(0, 15, span, 145, paint);
      rect(0, 15, span, 6, '#ac754a');
      rect(0, 16, span, 1, '#f4cc8d');
      rect(0, 153, span, 7, '#77462c');
      rect(0, 31, span, 96, '#76482c');
      c.save();
      c.translate(6, 35);
      c.beginPath();
      c.rect(0, 0, span - 12, 86);
      c.clip();
      hills(span - 12, 86, true);
      c.restore();
      rect(0, 55, span, 2, '#3b4436');
      rect(0, 121, span, 3, '#edc58a');
      for (let x = 0; x <= span; x += 40) {
        const post = x % 160 === 0;
        rect(x - (post ? 3 : 1), post ? 18 : 34, post ? 6 : 2, post ? 142 : 87, post ? oak : '#364337');
        rect(x + (post ? 2 : 1), 35, 0.8, 86, '#ffe9bcaa');
      }
      for (let x = 0; x < span; x += 160) {
        const cord = [];
        for (let i = 0; i <= 16; i++) {
          const a = x + i * 10, b = 20 + sin((i * PI) / 16) * 12;
          cord.push([a, b]);
          if (i % 2) beads.push([360 + a, b + 3.65]);
        }
        line(cord, iron, 0.9);
        glow(x + 79, 156, 70, 15, '#ffcc64', night ? 0.13 : 0.35);
      }
      c.restore();
      for (let x = 0; x < span; x += 160) {
        offset = plan.strip ? x + 80 : x;
        if (plan.strip) dressBay(x / 160);
        else plant(0.5, 0.5, 0, 1.17, '#c36e3a', '#557449', (x / 160) % 3);
      }
      offset = 0;
    }
    // The straight window has a shallow sill behind the desks. Keep its
    // details on the static canvas and in the same bay as the team grows.
    function dressBay(index) {
      const x = 360 + offset;
      switch (index % 5) {
        case 0:
          plant(.5, .5, 0, 1.45, sienna, '#698845', (index / 5) % 3);
          break;
        case 1: // Lamp and coffee on a little walnut sideboard.
          ellipse(x, 170, 38, 7, '#542c1959');
          roundRect(x - 27, 143, 54, 26, 2, '#864b2f', dark);
          rect(x - 25, 146, 50, 18, oak);
          rect(x - 1, 146, 2, 18, '#764127');
          for (const dx of [-5, 5]) dot(x + dx, 154, 1.6, wheat);
          rect(x - 30, 140, 60, 4, '#e7ac6b');
          lamp(.08, .74, 1, 1);
          mug(.7, .13, 1, cream, 1.45);
          break;
        case 2: // A row of clothbound books below the window.
          roundRect(x - 35, 128, 70, 37, 2, '#62351e', oak, 4);
          for (let j = 0; j < 10; j++) {
            const top = 134 + (j * 7 + index) % 11;
            rect(x - 31 + j * 6.3, top, 5.6, 161 - top, volumes[(j + index) % volumes.length]);
            rect(x - 30 + j * 6.3, top + 3, 4, 1.4, cream);
          }
          rect(x - 38, 124, 76, 4, '#edbb81');
          break;
        case 3: // Framed sunset print.
          roundRect(x - 30, 119, 60, 43, 2, cream, '#643c25', 3);
          rect(x - 24, 125, 48, 31, wheat);
          dot(x + 9, 135, 7, cream);
          poly([[x - 24, 149], [x - 7, 133], [x + 19, 156], [x - 24, 156]], sienna);
          poly([[x - 19, 156], [x + 12, 141], [x + 24, 148], [x + 24, 156]], pine);
          break;
        case 4:
          pile(.03, .65, 0, 5, 1.45);
          plant(.8, .18, 0, 1, cream, '#42735b', 1);
      }
    }
    box(0.02, 1.12, 1.47, 0.14, 7.94, 3.16, '#844f2b', true);
    plane(0.17, 8.92, 4.5, 'left', 7.64, 2.87, (w, h) => {
      hills(w, h);
      for (const x of [3, 49, 121])
        poly(
          [
            [x, 0],
            [x + 17, 0],
            [x + 63, h],
            [x + 39, h],
          ],
          '#faffdd22',
        );
      rect(0, 0, w, h, grad(0, 0, 0, h, '#3843284a', '#fff3d100', '#ffed7e0f'));
    });
    for (let i = 0; i <= 6; i++) {
      let w = i % 2 === 0 ? 0.105 : 0.052;
      box(0.17, 1.265 + i * 1.278 - w / 2, 1.56, 0.065, w, 3.01, '#354136', true);
    }
    for (let z of [1.55, 3.68, 4.52]) box(0.17, 1.2, z, 0.07, 7.77, 0.064, '#33372f', true);
    box(0.02, 1.01, 1.44, 0.48, 8.14, 0.118, '#ad7544', true);
    box(0.03, 1.01, 4.59, 0.28, 8.14, 0.099, '#c18f59', true);
    ln(
      [
        [0.25, 8.57, 4.51],
        [0.25, 8.57, 3.56],
      ],
      '#5c4432',
      0.72,
    );
    dot(...P(0.25, 8.57, 3.53), 1.16, brass);

    function plant(x, y, z, size, base = '#ba5e37', leaf = '#548145', shape = 0) {
      let s = size,
        [cx, cy] = P(x, y, z + 0.51 * s);
      shadow(x, y, z, 16 * s, 6 * s, 0.5);
      cylinder(x, y, z, 0.195 * s, 0.481 * s, base, s * 0.262);
      cylinder(x, y, z + 0.442 * s, 0.27 * s, 0.084 * s, base, s * 0.27, '#493321');
      let points = [];
      for (let i = 0; i < (shape === 2 ? 40 : 24); i++) {
        let t = i * 2.4 + rand() * 0.2,
          len = s * (5 + rand() * 13),
          dx = cos(t) * len,
          dy = 0.32 * sin(t) * len;
        let X = cx + dx,
          Y = cy + dy - s * ((shape === 1 ? 26 : shape === 2 ? 8 : 16) * (1 - i / 28) + rand() * 6);
        let ax = cx + (X - cx) * 0.54,
          ay = Y + 1 + rand() * 4;
        points.push([ax, ay, X, Y, dx]);
        c.beginPath();
        c.moveTo(cx, cy);
        c.quadraticCurveTo(cx - 0.16 * dx, Y + 4, ax, ay);
        fill(null, '#354d2f', max(0.5, s * 0.72));
      }
      for (let [ax, ay, X, Y, dx] of points.sort((a, b) => a[3] - b[3])) {
        let tint = 0.66 + rand() * 0.47 + (0.23 * (cx - X)) / s / 16;
        let a = [ax, ay],
          b = [X + dx * 0.1, Y + rand() * s * 7],
          r = (dx > 0 ? -1 : 1) * s * (2 + rand() * 1.75);
        c.beginPath();
        c.moveTo(...a);
        c.bezierCurveTo(ax + r, ay + r * 1.3, X + r * 1.5, Y - 6 * s, ...b);
        c.quadraticCurveTo((b[0] + ax) * 0.5, ay - r * 0.66, ...a);
        fill(shade(leaf, tint));
        c.beginPath();
        c.moveTo(...a);
        c.quadraticCurveTo(X, Y - 1.5 * s, ...b);
        c.quadraticCurveTo((b[0] + ax) * 0.5, ay - r * 0.66, ...a);
        fill(shade(leaf, 0.76 * tint));
      }
    }
    function mug(x, y, z, col = cream, s = 1) {
      shadow(x, y, z, 8 * s, 4 * s, 0.52);
      ellipse(...P(x + 0.15 * s, y, z + 0.14 * s), 2.1 * s, 2.8 * s, null, 0, col, 1.28 * s);
      cylinder(x, y, z, 0.127 * s, 0.277 * s, col, 0.134 * s, '#fff6ca');
      ellipse(...P(x, y, z + 0.279 * s), 3.4 * s, 1.51 * s, '#543422');
    }
    function pile(x, y, z, n, s = 1) {
      shadow(x + 0.24 * s, y + 0.2 * s, z, 17 * s, 6 * s, 0.44);
      for (let j = 0; j < n; j++) {
        let v = pick(volumes),
          a = x + rand() * 0.07;
        box(a, y, z, 0.56 * s, 0.4 * s, 0.032 * s, v);
        box(a + 0.013, y + 0.01, z + 0.032 * s, 0.53 * s, 0.37 * s, 0.066 * s, '#e7d1a5');
        box(a, y + 0.38 * s, z, 0.57 * s, 0.04 * s, 0.114 * s, v, true);
        box(a, y, z + 0.09 * s, 0.56 * s, 0.4 * s, 0.029 * s, v, true);
        z += 0.115 * s;
      }
    }
    function books(x, y, z, w, s = 1) {
      let i = 0;
      while (i < w - 0.064) {
        let h = (0.35 + rand() * 0.3) * s,
          m = min((0.055 + rand() * 0.099) * s, w - i),
          d = (0.245 + rand() * 0.08) * s;
        box(x + i, y, z, m, d, h, pick(volumes), true);
        if (rand() > 0.3)
          for (let j = 0; j < 2; j++)
            ln(
              [
                [x + i + 0.01, y + d, z + h - 0.082 - j * 0.056],
                [x + i + m - 0.01, y + d, z + h - 0.082 - j * 0.056],
              ],
              '#fff0bc93',
              0.8,
            );
        i += m + 0.008;
      }
    }
    function wallart(x, z, w, h, type) {
      box(x + 0.042, 0.008, z - 0.07, w + 0.025, 0.04, h + 0.1, '#25392d');
      box(x, 0.04, z, w, 0.122, h, '#915332', true);
      plane(x + 0.062, 0.17, z + h - 0.064, 'right', w - 0.124, h - 0.128, (a, b) => {
        rect(0, 0, a, b, '#f3e7c7');
        if (type === 0) {
          rect(3, 3, a - 6, b - 6, alt ? '#e4ab79' : '#efb64f');
          dot(a * 0.59, b * 0.35, a * 0.243, '#fff1c4');
          for (let i = 0; i < 3; i++)
            poly(
              [
                [3, b - 4],
                [3, b * 0.35 + i * 9],
                [a * 0.39, b * 0.61 + i * 3],
                [a * 0.66, b * 0.38 + i * 9],
                [a - 3, b * 0.6 + i * 4],
                [a - 3, b - 4],
              ],
              ['#c96331', '#693c28', '#193e38'][i],
            );
        } else if (type === 1) {
          rect(2, 2, a - 4, b - 4, alt ? '#8b503d' : '#193e35');
          line(
            [
              [a * 0.16, b * 0.25],
              [a * 0.16, b * 0.72],
              [a * 0.82, b * 0.72],
            ],
            '#f0cf8b',
            1,
          );
          for (let i = 0; i < 4; i++)
            rect(
              a * (0.25 + i * 0.135),
              b * (0.66 - 0.108 * i),
              a * 0.09,
              b * (0.06 + 0.108 * i),
              i === 3 ? '#e3754e' : '#ebd596',
            );
        } else {
          rect(1, 1, a - 2, b - 2, '#b57e50');
          for (let i = 0; i < 350; i++) dot(rand() * a, rand() * b, 0.33, pick(['#f4c5988c', '#93573499']));
          for (let i = 0; i < 6; i++) {
            let v = pick(['#ffd473', '#ffad6e', '#fff5d7', '#b6c9ac']);
            c.save();
            c.translate(a * (0.18 + (i % 3) * 0.31), b * (0.26 + floor(i / 3) * 0.47));
            c.rotate(rand() * 0.22 - 0.11);
            rect(-0.13 * a, -0.18 * b + 1, 0.25 * a, 0.37 * b, '#4827175a');
            rect(-0.13 * a, -0.18 * b, 0.25 * a, 0.37 * b, v);
            dot(0, -0.14 * b, 0.98, pick(['#204137', '#a94b31']));
            for (let j = 0; j < 4; j++)
              rect(-0.095 * a, b * (-0.08 + j * 0.06), (0.078 + rand() * 0.1) * a, 0.45, '#644b33c7');
            c.restore();
          }
        }
      });
    }
    offset = span;
    wallart(1.55, 2.5, 1.6, 2.04, 0);
    wallart(3.44, 3.07, 1.06, 1.37, 1);
    wallart(5.58, 3.08, 2.37, 1.42, 2);
    plane(8.39, 0.09, 4.58, 'right', 1.38, 1.5, (a, b) => {
      const r = a * 0.45;
      c.translate(a * 0.5, b * 0.465);
      dot(0, 2, r + 1, '#183c36');
      dot(0, 0, r + 1, '#703d25');
      dot(0, 0, r, '#dd9d56');
      dot(0, 0, r - 1.5, '#f4eace');
      for (let j = 0; j < 12; j++) {
        c.rotate(PI / 6);
        rect(-0.5, 2 - r, 1, j % 3 ? 1.35 : 2.75, '#303f33');
      }
      line(
        [
          [-5, -5],
          [0, 0],
          [8, -5.5],
        ],
        iron,
        1.4,
      );
      line(
        [
          [0, 0],
          [2, 9],
        ],
        sienna,
        0.62,
      );
      dot(0, 0, 1.32, iron);
    });
    softRect(0.85, 0.04, 0, 3.8, 1, 0.48, 0.58);
    box(0.85, 0.13, 0.04, 3.9, 0.9, 0.17, '#583821');
    box(0.85, 0.12, 0.19, 3.87, 0.77, 1.52, '#5e3620', true);
    box(0.85, 0.13, 0.19, 3.9, 0.9, 0.086, oak, true);
    for (let a of [0.85, 2.1, 3.44, 4.62]) box(a, 0.15, 0.15, 0.14, 0.9, 1.55, '#a26339', true);
    books(1.03, 0.64, 0.28, 0.99);
    pile(2.34, 0.58, 0.28, 4, 1.16);
    books(3.63, 0.67, 0.28, 0.9);
    box(0.85, 0.13, 0.89, 3.9, 0.9, 0.086, '#a05c37', true);
    books(1, 0.64, 0.99, 0.98);
    books(2.29, 0.64, 0.99, 1.12);
    box(3.7, 0.16, 0.98, 0.825, 0.852, 0.58, '#a7aa8c', true);
    box(3.91, 1.01, 1.21, 0.38, 0.015, 0.17, '#473d2e');
    box(3.95, 1.034, 1.24, 0.3, 0.01, 0.11, '#ffe7bf');
    box(0.79, 0.08, 1.62, 4.01, 1.01, 0.15, '#b87847', true);
    pile(2.05, 0.41, 1.77, 3, 1.13);
    box(3.2, 0.2, 1.77, 1.23, 0.61, 0.74, '#965a32', true);
    plane(3.26, 0.82, 2.456, 'right', 1.11, 0.645, (w, h) => {
      rect(0, 0, w, h, '#422f1e');
      dot(8, 8, 6.6, '#192b29');
      dot(8, 8, 2.7, '#423f31');
      rect(16, 2, 12, 6, '#cf8f45');
      rect(17, 3, 10, 3, '#f8d987');
      for (let i = 0; i < 3; i++) dot(18 + i * 4, 12, 1.65, '#edcb8a');
    });
    ln(
      [
        [4.29, 0.25, 2.5],
        [4.07, 0.25, 3.03],
      ],
      '#e8c69e',
      0.8,
    );
    plant(1.34, 0.62, 1.77, 0.94, '#c9803e', '#668c40', 0);
    plant(0.6, 1.3, 0, 1.28, '#e3c998', '#587e39', 1);
    offset = 0;
    plant(0.24, 2.21, 1.55, 0.61, '#d28445', '#5f913e');
    plant(0.23, 8.49, 1.56, 0.61, '#e6be78', '#577947');
    offset = span / 2;
    plane(2.87, 2.96, 0.005, 'floor', 6.3, 5.81, (w, h) => {
      rect(0, 0, w, h, '#77442c');
      rect(1, 1, w - 2, h - 2, alt ? '#4e6564' : '#b54f2c');
      for (let j of [2, 4, 13, 16]) {
        c.strokeStyle = j === 13 ? '#e49957' : '#edc383';
        c.lineWidth = j === 4 ? 2 : 1.16;
        c.strokeRect(j, j, w - 2 * j, h - 2 * j);
      }
      for (let i = 0; i < 2; i++) {
        for (let x = 10; x < w - 7; x += 10)
          for (let y of [9, h - 9]) {
            poly(
              [
                [x - 3.5, y],
                [x, y - 3],
                [x + 3.5, y],
                [x, y + 3],
              ],
              '#ffdc93',
            );
            dot(x, y, 1.9, '#36473c');
          }
        for (let x = 10; x < h - 7; x += 10)
          for (let y of [9, w - 9]) {
            poly(
              [
                [y - 3.5, x],
                [y, x - 3],
                [y + 3.5, x],
                [y, x + 3],
              ],
              '#ffdc93',
            );
            dot(y, x, 1.9, '#36473c');
          }
      }
      for (let i = 0; i < 5; i++)
        for (let j = 0; j < 5; j++) {
          let x = w * 0.5 + (i - 2) * 26,
            y = h * 0.5 + (j - 2) * 23;
          poly(
            [
              [x, y - 10],
              [x - 9.8, y],
              [x, y + 10],
              [x + 9.8, y],
            ],
            null,
            '#ecb377',
            0.75,
          );
          poly(
            [
              [x - 4, y],
              [x, y - 4],
              [x + 4, y],
              [x, y + 4],
            ],
            (i + j) % 2 ? '#273e31' : '#f4be80',
          );
        }
      for (let i = 0; i < 800; i++)
        rect(rand() * w, rand() * h, rand() * 3, 0.51, pick(['#fad5873c', '#3716142b']));
    });
    for (let i = 0; i < 72; i++)
      for (let j of [2.956, 8.781]) {
        let x = 2.89 + i * 0.088;
        ln(
          [
            [x, j],
            [x + rand() * 0.04, j + (j > 3 ? 1 : -1) * (0.08 + rand() * 0.084)],
          ],
          '#f8dfae',
          0.87,
        );
      }
    offset = 0;
    if (!night) {
      for (let i = 0; i < 6; i++) {
        let y = 1.23 + i * 1.28;
        for (let [a, b] of [
          [1.58, 3.61],
          [3.75, 4.45],
        ]) {
          let m = a * 1.82,
            n = b * 1.82;
          face(
            [
              [m, y + a * 0.18],
              [m, y + 1.17 + a * 0.18],
              [n, y + 1.17 + b * 0.18],
              [n, y + b * 0.18],
            ],
            grad(...P(m, y), ...P(n, y), '#ffe3932b', '#fff2af68'),
          );
        }
      }
    }

    function strand(x, y, z, dx, dy, dz, n, dip) {
      const pts = [];
      for (let j = 0; j <= n * 2; j++) {
        const f = j / n / 2;
        let a = P(x + dx * f, y + dy * f, z + f * dz - sin(f * PI) * dip);
        pts.push(a);
        if (j % 2) beads.push([a[0], a[1] + 3.65]);
      }
      line(pts, '#352a23', 0.88);
    }
    strand(0.185, 9.78, 4.91, 0, -4.7, 0.07, 6, 0.405);
    strand(0.185, 5.08, 4.98, 0, -4.93, -0.03, 6, 0.385);
    offset = span;
    strand(0.16, 0.144, 4.95, 4.69, 0, 0.05, 6, 0.36);
    strand(4.85, 0.144, 5, 4.97, 0, -0.08, 6, 0.254);
    offset = 0;
    for (let [x, y] of beads) {
      rect(x - 0.88, y - 4.1, 1.76, 3.45, iron);
      ellipse(x, y, 1.51, 1.995, '#ffe698', 0, '#9e612c', 0.61);
    }

    function screen(x, y, z, side, w, kind) {
      const right = side === 'right',
        h = w * 0.64;
      const hbox = (a, b, v, d, l, j, col) =>
        right
          ? box(x + a, y + b, z + v, d, l, j, col, true)
          : box(x + b, y - a - d, z + v, l, d, j, col, true);
      panels.push([x + (right ? 0 : 0.046), y + (right ? 0.046 : 0), z + 0.303 + h, side, w, h]);
      const center = [x + (right ? w / 2 : 0), y + (right ? 0 : -w / 2), z];
      shadow(...center, w * 13, 8, 0.52);
      hbox(w * 0.33, -0.19, 0, w * 0.34, 0.52, 0.048, '#33372b');
      hbox(w * 0.463, 0, 0.04, w * 0.074, 0.088, 0.45, '#444741');
      hbox(-0.05, -0.12, 0.226, w + 0.1, 0.155, h + 0.12, '#25322f');
      plane(x + (right ? 0 : 0.046), y + (right ? 0.046 : 0), z + 0.303 + h, side, w, h, (a, b) => {
        rect(0, 0, a, b, grad(0, 0, a, b, '#1c433f', '#102827'));
        rect(0.8, 0.8, a - 1.6, 3.9, '#385953');
        for (let j = 0; j < 3; j++) dot(3.2 + 2.35 * j, 2.64, 0.75, ['#ed8051', '#f5cc81', '#a0c0a2'][j]);
        if (kind === 'test') {
          for (let j = 0; j < 4; j++) {
            let ya = 7 + (j * (b - 8)) / 4;
            line(
              [
                [4, ya + 1],
                [5.3, ya + 2.3],
                [7.7, ya - 0.65],
              ],
              '#a6f6a0',
              1.12,
            );
            rect(11, ya, 10 + rand() * 14, 1.25, '#d2f2e2');
            rect(a - 10, ya, 7, 1.25, '#85cba4');
          }
        } else if (kind === 'code') {
          rect(0, 5, 8, b - 5, '#112d2f');
          for (let j = 0; j < 11; j++) rect(1, 6 + j * 2.6, 3 + rand() * 3, 1, '#47726b');
          for (let j = 0; j < 10; j++) {
            let start = 10 + (j % 4) * 2.8;
            for (let k = 0; k < 2 + rand() * 3; k++) {
              let m = 3 + rand() * 8;
              rect(
                start,
                7 + ((b - 8) * j) / 10,
                m,
                1.45,
                pick(['#ed8471', '#f4cd6c', '#77c2a0', '#e6e2bc', '#83bbd0']),
              );
              start += m + 2;
            }
          }
        } else {
          for (let j = 0; j < 7; j++) {
            rect(0, 6 + j * 3, a, 2.8, j === 1 ? '#853b30' : j === 2 ? '#32874e' : '#14302d');
            rect(3, 7 + j * 3, 10 + rand() * 17, 0.8, '#dad9b3');
          }
        }
        rect(0, 0, a, 1, '#abc4b1a0');
      });
      let t = P(center[0], center[1], center[2] + h * 0.5 + 0.26);
      lamps.push([...t, w * 19, 26, '#82ffdd', 0.22]);
    }
    function keyboard(x, y, z, side, w = 1.56) {
      const L = side === 'left';
      box(x, y, z, L ? 0.53 : w, L ? w : 0.53, 0.06, '#36453b', true);
      plane(x, y, z + 0.062, 'floor', L ? 0.53 : w, L ? w : 0.53, (a, b) => {
        if (L) {
          c.translate(a, 0);
          c.rotate(PI / 2);
          let t = a;
          a = b;
          b = t;
        }
        for (let j = 0; j < 4; j++)
          for (let i = 0; i < 13; i++)
            rect(
              1.1 + (i * (a - 2)) / 13,
              1 + (j * (b - 1)) / 4,
              (a - 2) / 13 - 0.5,
              (b - 1) / 4 - 0.6,
              j === 0 && !i ? '#df7647' : i % 12 === 0 ? '#a5a799' : '#f1dfbf',
            );
      });
    }
    function lamp(x, y, z, dir = 1) {
      cylinder(x, y, z, 0.234, 0.05, iron);
      let q = [x, y, z + 0.07],
        r = [x - 0.13 * dir, y + 0.1, z + 0.71],
        s = [x + 0.4 * dir, y + 0.04, z + 1.32],
        l = P(s[0], s[1], s[2] - 0.27);
      ln([q, r, s], '#172726', 3);
      ln([q, r, s], '#867451', 0.75);
      for (let t of [q, r, s]) dot(...P(...t), 2.32, '#162323');
      cylinder(s[0], s[1], s[2] - 0.27, 0.283, 0.27, '#da8c32', 0.13);
      ellipse(l[0], l[1] + 0.45, 9.02, 4.34, '#ffed99');
      glow(...l, 18, 11, '#ffc649', 0.4);
      lamps.push([l[0], l[1] + 10, 36, 34, '#ffab36', 0.75], [l[0] - 2, l[1] + 31, 46, 23, '#ffe182', 0.47]);
    }
    function bot(x, y, z, id, scale) {
      shadow(x, y, z, 33 * scale, 12 * scale, 0.6);
      const pos = plan.seats[id];
      seats[id] = { at: [pos.x, pos.y], dir: pos.d, scale };
    }
    function seat(x, y, col) {
      shadow(x, y, 0, 32, 16, 0.7);
      for (let t = 0; t < 5; t++) {
        let a = t * PI * 0.4,
          b = x + cos(a) * 0.53,
          r = y + sin(a) * 0.53;
        ln(
          [
            [x, y, 0.28],
            [b, r, 0.13],
          ],
          iron,
          2.8,
        );
        dot(...P(b, r, 0.078), 2.2, iron);
      }
      cylinder(x, y, 0.22, 0.067, 0.58, '#514638');
      box(x - 0.43, y - 0.44, 0.705, 0.88, 0.88, 0.13, col, true);
    }
    function desk(x, y, w, d, col) {
      softRect(x + 0.16, y + 0.1, 0, w, d, 0.49, 0.45);
      for (let a of [x + 0.11, x + w - 0.21])
        for (let b of [y + 0.11, y + d - 0.21]) {
          shadow(a, b, 0, 9, 5, 0.65);
          box(a, b, 0, 0.13, 0.13, 1.25, '#4a3c28', true);
        }
      box(x + 0.14, y + 0.16, 1.023, w - 0.28, d - 0.34, 0.21, '#6f442c', true);
      box(x, y, 1.2, w, d, 0.145, col, true);
      for (let i = 0; i < 12; i++) {
        let f = rand();
        ln(
          [
            [x + (w > d ? 0 : w * f), y + (w > d ? d * f : 0), 1.345],
            [x + (w > d ? w : w * f), y + (w > d ? d * f : d), 1.345],
          ],
          '#86472945',
          0.33,
        );
      }
    }
    shadow(1.7, 5.7, 0, 62, 29, 0.69, -0.48);
    desk(0.51, 3.35, 1.86, 4.47, '#be854f');
    box(0.69, 6.78, 0.037, 1.3, 0.92, 1.123, '#925b31', true);
    for (let i = 0; i < 3; i++) {
      box(1.96, 6.814, 0.11 + i * 0.34, 0.08, 0.83, 0.29, '#a9764c', true);
      box(2.034, 7.12, 0.24 + i * 0.34, 0.045, 0.29, 0.049, '#503d2e', true);
    }
    slab(1.27, 4.09, 1.35, 1, 2.82, '#466353', '#8d6c42');
    screen(0.98, 6.56, 1.35, 'left', 2.21, 'code');
    keyboard(1.594, 4.74, 1.353, 'left', 1.55);
    ellipse(...P(1.941, 4.397, 1.395), 4.25, 2.73, '#d2c7a9', 0.435);
    plant(1.01, 3.929, 1.34, 0.795, '#dcb771', '#6d8738');
    lamp(1.025, 7.512, 1.345, 1);
    mug(1.96, 7.008, 1.35);
    seat(2.88, 6.12, '#214841');
    bot(2.88, 6.12, 0.85, 0, 1.14);
    offset = span;
    shadow(6.05, 1.47, 0, 61, 27, 0.59, 0.35);
    desk(4.27, 0.22, 4.34, 1.85, '#bf8552');
    box(7.55, 0.46, 0.039, 0.77, 1.36, 1.12, '#324634', true);
    for (let i = 0; i < 3; i++) {
      box(7.6, 1.81, 0.08 + i * 0.36, 0.68, 0.05, 0.324, '#3d5845', true);
      box(7.8, 1.857, 0.21 + i * 0.36, 0.26, 0.05, 0.048, '#dbb76e', true);
    }
    slab(4.975, 0.9, 1.348, 2.8, 1.07, '#504434', '#a57841');
    screen(5.18, 0.85, 1.36, 'right', 1.98, 'test');
    keyboard(5.52, 1.328, 1.35, 'right', 1.39);
    ellipse(...P(7.329, 1.61, 1.41), 4.89, 2.68, '#d6c5aa', -0.401);
    mug(4.876, 1.479, 1.35, '#b25c2e');
    pile(7.6, 0.54, 1.35, 4, 0.99);
    lamp(4.6, 0.67, 1.35, -1);
    seat(6.12, 2.88, '#585c45');
    bot(6.12, 2.88, 0.85, 1, 1.14);
    plant(9.367, 2.889, 0, 1.72, '#d2a16d', '#61813a', 1);

    function sofa() {
      let x = 2.59,
        y = 6.95;
      softRect(x + 0.15, y + 0.06, 0, 1.62, 2.75, 0.38, 0.58);
      for (let a of [x + 0.15, x + 1.414])
        for (let b of [y + 0.206, y + 2.505]) box(a, b, 0, 0.167, 0.154, 0.33, '#643f26', true);
      box(x, y, 0.2, 1.822, 2.801, 0.35, '#2c4b3f', true);
      box(x + 0.1, y, 0.485, 1.69, 2.766, 0.136, '#234737', true);
      for (let a of [0, 1]) {
        box(x + 0.309, y + 0.191 + 1.197 * a, 0.568, 1.504, 1.161, 0.237, '#497458', true);
        box(x + 0.029, y + 0.183 + 1.189 * a, 0.578, 0.433, 1.155, 0.835, '#416e56', true);
        for (let n = 0; n < 3; n++)
          ln(
            [
              [x + 0.36, y + 0.25 + 1.19 * a + 0.07 * n, 0.809],
              [x + 1.79, y + 0.25 + 1.19 * a + 0.07 * n, 0.809],
            ],
            '#bdd7924a',
            0.35,
          );
      }
      for (let b of [y, y + 2.54]) {
        box(x, b, 0.41, 1.838, 0.25, 0.674, '#375e4c', true);
        box(x, b, 1.086, 1.836, 0.254, 0.094, '#497155', true);
        box(x, b, 0.42, 0.336, 0.25, 0.958, '#395b44', true);
      }
      shadow(3.49, 8.337, 0.81, 26, 10, 0.67, -0.51);
      const a = P(3.54, 8.327, 0.85);
      c.save();
      c.translate(...a);
      c.rotate(-0.41);
      ellipse(0, -2, 16, 8, '#e9d6ac');
      ellipse(0, -4.4, 16.2, 8.4, '#cf7634');
      ellipse(-1, -6, 12.7, 6.11, '#e89849');
      for (let j = -7; j < 5; j += 4) ellipse(j, -9, 1.05, 2.66, '#984223', 0.63);
      c.beginPath();
      c.moveTo(-14, -4);
      c.bezierCurveTo(-19, 3, -8, 6, 6, 3);
      fill(null, '#bb5e2d', 4.02);
      dot(5, 3, 2.01, '#fff2c9');
      c.rotate(0.34);
      c.translate(11, -1.42);
      poly(
        [
          [-5.8, -3.4],
          [-6.81, -10],
          [-1.8, -6],
          [1.7, -6],
          [6, -9.22],
          [5.75, -2.9],
        ],
        '#de7737',
      );
      ellipse(0, -1, 7.15, 5.61, '#e7883d');
      ellipse(1, 1.52, 5.69, 3.37, '#fff2ce');
      for (let x of [-2.86, 2.65])
        line(
          [
            [x - 1, -1.88],
            [x, -1.29],
            [x + 1, -1.83],
          ],
          '#2d281e',
          0.73,
        );
      dot(0.27, 0.02, 0.64, '#b45a42');
      c.restore();
    }
    offset = 0;
    plant(1.07, 9.026, 0, 1.64, '#b85c37', '#5c8334', 1);
    plant(1.92, 9.452, 0, 0.786, '#dbb275', '#587d43');
    sofa();
    if (!grow) {
      shadow(6.747, 6.561, 0, 40, 13, 0.63);
      cylinder(6.747, 6.561, 0.07, 0.774, 0.39, '#ad652c', 0.754, '#edac58');
      bot(6.64, 6.64, 0.446, 2, 1.16);
      softRect(7.034, 6.863, 0.01, 1.951, 1.184, 0.253, 0.64);
      for (let x of [7.116, 8.78]) for (let y of [6.99, 7.884]) box(x, y, 0, 0.123, 0.124, 0.622, '#604326');
      box(7.022, 6.851, 0.58, 1.953, 1.204, 0.142, '#bc7b46', true);
      box(7.129, 6.89, 0.734, 1.145, 0.821, 0.05, '#3c493e', true);
      box(7.128, 7.725, 0.766, 1.165, 0.057, 0.786, '#495650', true);
      plane(7.121, 7.798, 1.55, 'right', 1.178, 0.781, (a, b) => {
        rect(0, 0, a, b, grad(0, 0, a, b, '#46605a', '#243b38'));
        c.beginPath();
        c.arc(a * 0.5, b * 0.5, 4.33, 0, 2 * PI);
        fill(null, '#f0e3bd', 1.7);
        dot(a * 0.62, b * 0.68, 2.39, '#efb84a');
      });
      mug(8.62, 7.29, 0.731, '#e9e0c5', 0.85);
    }
    offset = span;
    pile(8.523, 5.21, 0.013, 4, 1.138);
    plant(9.25, 4.81, 0, 0.83, '#ffdfaa', '#657f36', 2);
    offset = 0;

    // Look under the front edge of the preceding floor. The walls, window
    // and shelves use the same projection as the roof studio.
    function lowerStudio(above, level) {
      c.save();
      c.translate(0, above);
      Path([[107, -122], [360, 0], [360 + span, 0], [613 + span, -122],
        [613 + span, 118], [107, 118]], true);
      c.clip();
      c.save();
      c.translate(0, -176);
      rect(107, 160, 506 + span, 170, grad(360, 160, 360, 330, '#311908cf', '#572d1550', '#ffda8300'));
      const color = [paint, '#526875', '#99533d', '#4b6660'][(level + palette) % 4];
      for (const side of ['left', 'right']) {
        const left = side === 'left';
        offset = left ? 0 : span;
        plane(0, left ? 10 : 0, 8, side, 10, 8, (w, h) => {
          rect(0, 0, w, h, left ? '#d5bb8d' : color);
          for (let j = 0; j < w; j += 15) {
            rect(j, 0, 1, h, '#241c203d');
            rect(j + 1, 0, 1, h, '#ffedc82b');
          }
          rect(0, 0, w, h, grad(0, 0, 0, h, '#22150e99', '#170d1200', '#25191244'));
          rect(0, h - 9, w, 9, '#6b402b');
          rect(0, h - 9, w, 1, '#efbd82');
        });
      }
      offset = 0;
      box(0, 5.04, 1.28, 0.16, 4.42, 3.14, '#7c472d', true);
      plane(0.17, 9.32, 4.27, 'left', 4.14, 2.85, (w, h) => {
        hills(w, h);
        for (let j = 1; j < 4; j++) rect((w * j) / 4, 0, 2.2, h, '#354136');
        rect(0, 19, w, 2, '#354136');
      });
      box(0, 4.93, 1.2, 0.52, 4.65, 0.14, '#b87643', true);
      plant(0.3, 7.63, 1.34, 0.78, '#ae562f', '#567546', 1);
      offset = span;
      box(5.65, 0.03, 0.13, 3.86, 0.58, 1.52, '#5b3625', true);
      for (const z of [0.2, 0.92]) {
        box(5.65, 0.04, z, 3.86, 0.82, 0.09, oak, true);
        books(5.77, 0.52, z + 0.09, 1.68);
        books(7.69, 0.52, z + 0.09, 1.65);
      }
      box(5.59, 0, 1.64, 4.02, 0.95, 0.12, '#aa643f', true);
      wallart(6.35, 2.17, 1.67, 1.62, level % 3);
      plant(8.63, 0.54, 1.76, 1.09, '#f2c688', '#63904b', level % 3);
      offset = 0;
      c.restore();
      // A solid timber fascia with a lit lower lip separates adjacent floors.
      function beam(length, color) {
        rect(0, 0, length, 60, grad(0, 0, 0, 60, '#190e0bea', '#361c0e56', '#311b1300'));
        rect(0, 0, length, 18, color);
        rect(0, 0, length, 3, '#e7b375');
        rect(0, 13, length, 2, '#492918');
        rect(0, 17, length, 1.5, '#ffcd82');
        for (let i = 12; i < length; i += 36) dot(i, 8, 1.3, '#e1ad68');
      }
      if (span) {
        c.save();
        c.translate(360, 0);
        beam(span, '#79462b');
        c.restore();
      }
      for (const side of [-1, 1]) {
        const corner = side < 0 ? 360 : 360 + span;
        c.save();
        c.translate(corner, 0);
        c.transform(side, -V / U, 0, 1, 0, 0);
        beam(253, side < 0 ? '#855132' : '#633b28');
        c.restore();
        const x = corner + side * 156;
        line([[x, -56], [x, -35]], iron, 1.6);
        glow(x, -29, 33, 35, '#ffcc60', 0.55);
        dot(x, -28, 4, '#fff7bd');
        poly([[x - 10, -29], [x - 4, -37], [x + 4, -37], [x + 10, -29]], brass, '#5e4126');
        lamps.push([x, above - 27, 60, 70, '#ffcd66', 0.5]);
      }
      c.restore();
    }

    if (grow) {
      const fromXY = (x, y) => [(y - 160) / V / 2 + (x - 360) / U / 2, (y - 160) / V / 2 - (x - 360) / U / 2];

      for (const [level, base] of plan.bases.entries()) {
        if (level) lowerStudio(plan.bases[level - 1], level);
        plant(...fromXY(132, base - 132), 0, 1.4, '#f3d493', '#4a7841', 0);
        plant(...fromXY(586 + span, base - 129), 0, 1.62, '#ab542c', '#5f864a', 1);
      }
      for (const [i, pos] of plan.seats.entries()) {
        if (i < firstLaptop) continue;
        const { x: X, y: Y, d } = pos;
        const [x, y] = fromXY(X, Y + 18);
        const tone = enamel[i % enamel.length];
        // Individual cotton rugs and small backed swivel chairs.
        ellipse(X, Y + 24, 54, 23, '#65321154');
        ellipse(X, Y + 23, 54, 22, shade(tone, 0.65), 0, '#ffe2aa', 1.4);
        ellipse(X, Y + 23, 48, 19, shade(tone, 0.72), 0, '#f8d8aa99', 0.83);
        ellipse(X, Y + 23, 41, 16, shade(tone, 0.81), 0, '#f8d8aa77', 0.8);
        seat(x, y, '#4f614e');
        seats[i] = { at: [X, Y], dir: d, scale: 1.17 };
        shadow(x, y, 0.15, 53, 18, 0.43);
        // Place the keyboard at the end of the articulated arms.
        c.save();
        c.translate(X, Y);
        c.scale(-d, 1);
        const soft = alt ? '#aa7647' : '#a96537';
        for (const [a, b] of [
          [-20, 12],
          [31, 35],
          [59, 20],
        ]) {
          ellipse(a, b + 9, 7, 3, '#42261855');
          line(
            [
              [a, b - 12],
              [a, b + 8],
            ],
            '#453322',
            4.35,
          );
          line(
            [
              [a - 1, b - 12],
              [a - 1, b + 8],
            ],
            '#9e6945',
            1.2,
          );
        }
        poly(
          [
            [-24, 1],
            [31, 27],
            [65, 11],
            [65, 16],
            [31, 33],
            [-24, 6],
          ],
          shade(soft, 0.62),
          '#50301f',
          0.73,
        );
        poly(
          [
            [-24, 1],
            [31, 27],
            [31, 33],
            [-24, 6],
          ],
          shade(soft, 0.87),
          '#50301f',
          0.6,
        );
        poly(
          [
            [-24, 1],
            [8, -14.3],
            [65, 11],
            [31, 27],
          ],
          grad(-4, -2, 23, 26, '#d69d5f', '#bb7847'),
          '#ffda99',
          0.9,
        );
        for (let i = 0; i < 7; i++) {
          const a = -22 + i * 4,
            b = 1 - i * 1.87;
          line(
            [
              [a, b],
              [a + 55, b + 25.4],
            ],
            '#78462766',
            0.45,
          );
        }
        poly(
          [
            [-15, 1],
            [3, -7],
            [35, 8],
            [18, 16],
          ],
          '#233b37',
          '#ce984f',
          0.8,
        );
        poly(
          [
            [-11, 1],
            [3, -5],
            [28, 7],
            [15, 13],
          ],
          '#334746',
          '#b2aa8d',
          0.7,
        );
        for (let l = 0; l < 3; l++)
          for (let k = 0; k < 7; k++) {
            const a = -6 + l * 2.7 + k * 2.96,
              b = 0.8 - l * 1.27 + k * 1.47;
            line(
              [
                [a, b],
                [a + 1.53, b + 0.7],
              ],
              '#c2cdbd',
              0.8,
            );
          }
        c.restore();
        const [mx, my] = fromXY(X - 44 * d, Y + 8);
        if (i % 3 === 1) plant(mx, my, 0, 0.82, '#ffe0a2', '#4e7644', 1);
        else mug(mx, my, 0, i % 2 ? '#f4d4a4' : '#4e6757', 0.94);
        if (i % 2 === 1) plant(...fromXY(X - 44, Y + 5), 0, 1.04, '#b45d34', '#55783b', i % 3);
        else pile(...fromXY(X + 34, Y + 10), 0, 3, 0.82);
        lamps.push([X, Y - 17, 46, 48, '#ffcd66', 0.58]);
      }
      for (let i = 0; i < 2; i++) {
        const xx = 110 + i * (500 + span);
        for (let j = 8; j < grow; j += 28) {
          glow(xx, j + 276, 8, 13, '#ffcf65', 0.42);
          dot(xx, j + 276, 1.7, '#ffe9b8');
        }
      }
    }
    c.save();
    c.globalCompositeOperation = 'source-atop';
    if (night) {
      const shadowCanvas = document.createElement('canvas');
      shadowCanvas.width = canvas.width;
      shadowCanvas.height = canvas.height;
      const dim = shadowCanvas.getContext('2d');
      dim.scale(S, S);
      dim.fillStyle = grad(200, 40, 500, 420, '#0e1c4ba4', '#141744c4', '#0b1f40cc');
      dim.fillRect(0, 0, W, H);
      dim.globalCompositeOperation = 'destination-out';
      function beam(x, y, w, h, s) {
        dim.save();
        dim.translate(x, y);
        dim.scale(w, h);
        let g = dim.createRadialGradient(0, 0, 0, 0, 0, 1);
        g.addColorStop(0, '#fff');
        g.addColorStop(0.36, '#ffffffc7');
        g.addColorStop(1, '#ffffff00');
        dim.fillStyle = g;
        dim.globalAlpha = s;
        dim.fillRect(-1, -1, 2, 2);
        dim.restore();
      }
      for (let l of lamps) {
        let screen = l[4] === '#82ffdd';
        beam(l[0], l[1], l[2] * 1.59, l[3] * 1.58, screen ? 1 : 0.91);
      }
      for (let [a, b] of beads) beam(a, b, 34, 27, 0.5);
      for (const pos of plan.seats.slice(0, 2)) beam(pos.x, pos.y - 33, 48, 41, 0.75);
      if (!grow) beam(...P(7.6, 7.1, 1.15), 57, 54, 0.73);
      beam(242, 292, 60, 41, 0.38);
      c.drawImage(shadowCanvas, 0, 0, W, H);
      for (let [x, y] of beads) {
        glow(x, y, 14, 15, '#ffb232', 0.49);
        glow(x, y, 6, 7, '#ffe687', 0.63);
        ellipse(x, y, 1.56, 2.11, '#fffbcd');
      }
      for (let l of lamps)
        if (l[4] === '#ffab36') {
          let [x, y] = l;
          glow(x, y - 10, 31, 27, '#ffa02c', 0.35);
          glow(x, y, 15, 27, '#ffb730', 0.35);
          ellipse(x, y - 10, 8.54, 4.1, '#fff3ae');
        }
      glow(...P(0, 6.5, 3.5), 93, 54, '#5aa5ed', 0.15, -0.45);
      glow(380, 303, 58, 45, '#e88b35', 0.131);
    } else {
      glow(235, 137, 171, 68, '#ffe18b', 0.12, -0.45);
      glow(378, 294, 130, 65, '#ffe787', 0.084, 0.4);
      for (const l of lamps) if (l[4] === '#ffab36') glow(l[0], l[1] - 9, 26, 21, l[4], 0.189);
    }
    c.restore();
    const im = c.getImageData(0, 0, W * S, H * S),
      p = im.data;
    for (let j = 0; j < p.length; j += 4) {
      if (!p[j + 3]) continue;
      let val = (rand() - 0.5) * 13;
      p[j] += val;
      p[j + 1] += val;
      p[j + 2] += val;
    }
    c.putImageData(im, 0, 0);
  }
  if (canvas) furnish();
  // The room, lamps, texture and furniture are rendered once per theme.
  // Keep only the terminals, articulated bots and their signals on the moving layer.
  function motionLayer() {
    const ox = 117,
      oy = 99,
      w = 486 + span,
      h = H - 99;
    if (surface) {
      surface.width = w * S;
      surface.height = h * S;
      c = surface.getContext('2d');
      c.scale(S, S);
      c.translate(-ox, -oy);
      c.lineJoin = 'round';
      c.lineCap = 'round';
    }
    const cycle = (t, p) => t / p - floor(t / p),
      clip = (n) => max(0, min(1, n));
    const smooth = (n) => ((n = clip(n)), n * n * (3 - 2 * n));
    const ease = (t, a, b) => smooth((t - a) / (b - a));
    const mixAll = (a, b, k) => a.map((n, i) => n + (b[i] - n) * k);
    const tau = 2 * PI;
    const rigs = Array.from({ length: Math.max(3, plan.seats.length) }, () => ({}));
    // Shapes are shared with the SVG portraits. Parse each path only once.
    const shapes = new Map(),
      looks = new Map();
    function path(d) {
      let shape = shapes.get(d);
      if (!shape) shapes.set(d, (shape = new Path2D(d)));
      return shape;
    }
    function lookOf(bot) {
      let look = looks.get(bot);
      if (!look) {
        if (looks.size > 256) looks.clear();
        looks.set(bot, (look = { ...robotShape(bot), coat: robotCoat(bot, night) }));
      }
      return look;
    }
    function draw(parts, coat) {
      for (const [d, color, stroke, width] of parts) {
        const shape = path(d);
        if (color) {
          c.fillStyle = coat[color] ?? color;
          c.fill(shape);
        }
        if (stroke) {
          c.strokeStyle = coat[stroke] ?? stroke;
          c.lineWidth = width;
          c.stroke(shape);
        }
      }
    }
    const toneOf = (s) => (s.house ? robotTone.typing : robotTone[robotMode(s)]);
    const frame = (t, states, still = false) => {
      c.clearRect(ox, oy, w, h);
      terminal(0, states[0] ?? { v: 2 }, still ? 1.6 : t);
      c.save();
      c.translate(span, 0);
      terminal(1, states[1] ?? { v: 2 }, still ? 1.6 : t + 0.8);
      c.restore();
      for (let id = 0; id < firstLaptop; id++) if (states[id]) actor(id, states[id], t, still || states[id].unknown);

      for (let id = firstLaptop; id < plan.seats.length; id++) {
        if (!states[id]) continue;
        const pos = seats[id],
          tone = toneOf(states[id]);
        actor(id, states[id], t, still || states[id].unknown);
        c.save();
        c.translate(...pos.at);
        c.scale(-pos.dir, 1);
        // The lid sits in front of the keyboard, never the face.
        poly(
          [
            [-10, 3],
            [20, 17],
            [24, -1],
            [-7, -15],
          ],
          grad(0, 0, 21, 13, '#405657', '#172d2b'),
          '#132c27',
          1,
        );
        line(
          [
            [-7, -15],
            [24, -1],
            [20, 17],
          ],
          '#b6cbb9',
          1.1,
        );
        line(
          [
            [-10, 4],
            [20, 18],
            [35, 11],
          ],
          '#20332f',
          2,
        );
        ellipse(6.9, 1, 3.9, 4.6, null, -0.48, '#fff1c7', 1.54);
        dot(9.7, 4.4, 1.74, '#ffbd56');
        dot(18, 13, 1.3, tone);
        glow(19, 13, 4, 3, tone, 0.41);
        c.restore();
      }

      for (let i=plan.seats.length;i<states.length;i++) {
        const child=states[i];
        if (child?.spot) minion(child,t,still || child.unknown,child.spot);
      }
      if (grow || !states[2]) return;
      const [x, y] = P(7.74, 7.801, 1.15),
        tone = toneOf(states[2]);
      glow(x, y, 8, 6, tone, still ? 0.25 : 0.28 + 0.13 * sin(4 * t));
      dot(x + 3.4, y + 4.2, 2.05, tone);
    };
    const helpers=new WeakMap();
    function minion(child,now,still,{x,y,scale}) {
      let rig=helpers.get(child);
      if (!rig) {
        const bot=minionTraits(child.id,child.deskId);
        helpers.set(child,rig={bot,...minionLook(bot,night)});
      }
      const {bot,coat}=rig, mode=robotMode(child), tone=robotTone[mode];
      const pose=minionPose(bot,mode,now,now-child.start,child.entered,still);
      c.save();
      c.translate(x,y);
      c.scale(scale,scale);
      // A brass-rimmed little footplate sits on the floor through each jump.
      ellipse(0,14,14,4,'#321f1677');
      ellipse(0,12,12,3.6,coat.sideDark,0,coat.gold,1);
      c.translate(0,-pose.lift);
      draw(rig.feet,coat);
      c.rotate(pose.turn);
      c.save();
      c.translate(0,pose.bob);
      if (bot.hat==='rotor') c.scale(.8+.2*pose.bob,1);
      draw(rig.hat,coat);
      c.restore();
      draw(rig.shell,coat);
      for (const side of [-1,1]) {
        c.save();
        c.scale(side,1);
        c.translate(0,side*pose.hands);
        draw(rig.arm,coat);
        c.restore();
        const x=side*4.2+pose.gaze;
        if (bot.eyes==='goggles') ellipse(side*4.25,0,4.1,4.4,null,0,coat.trim,.85);
        if (mode==='failed') {
          for (const d of [-2,2]) line([[x-2,d],[x+2,-d]],tone,1.6);
        } else if (mode==='complete') {
          line([[x-2,1],[x,-1.6],[x+2,1]],tone,1.5);
        } else {
          ellipse(x,0,rig.eye,3.2*pose.eyes,tone);
          if (pose.eyes>.5) dot(x-.75,-1,.96,'#fffefa');
        }
      }
      if (mode==='typing' || mode==='working' || mode==='shell') {
        roundRect(-8,7,16,5,1.5,coat.dark,coat.shell,.7);
        for (let j=-5;j<=5;j+=5) dot(j,9.5,1,pose.hands*j>0 ? tone : coat.trim);
      } else if (mode==='idle' || mode==='waiting') {
        c.font='bold 10px sans-serif';
        c.fillStyle=coat.dark;
        c.strokeStyle='#fff5d5';
        c.lineWidth=2;
        const mark=mode==='idle'?'z':'!';
        c.strokeText(mark,10,-9+pose.bob);
        c.fillText(mark,10,-9+pose.bob);
      }
      c.restore();
    }
    function terminal(i, s, t) {
      const a = panels[i];
      if (!a) return;
      const mode = robotMode(s),
        col = toneOf(s);
      t += robotFor({ id: s.id, seat: i }).phase * 6;
      plane(...a, (w, h) => {
        const back = { waiting: '#382e21', failed: '#411f25', idle: '#162e36', offline: '#232b2d' }[mode] ?? '#123933';
        rect(0, 0, w, h, back);
        rect(0, 0, w, 4.8, '#effffc22');
        for (let j = 0; j < 3; j++) dot(3.2 + 2.35 * j, 2.5, 0.78, ['#ec8055', '#f4cc81', '#a0c0a2'][j]);
        const row = (j) => 8.8 + (j * (h - 8)) / 4;
        function check(x, y, color, width = 1.21) {
          line(
            [
              [x - 2, y],
              [x - 0.7, y + 1.5],
              [x + 2, y - 1.55],
            ],
            color,
            width,
          );
        }
        if (mode === 'shell') {
          // Commands resolve one after another, with a prompt underneath.
          for (let j = 0; j < 4; j++) {
            const yy = row(j),
              progress = clip(cycle(t, 4.4) * 5 - j);
            if (progress === 1) check(6, yy, col);
            else if (progress) {
              const r = progress * tau;
              line(
                [
                  [6 + 1.68 * sin(r), yy + 1.68 * cos(r)],
                  [6, yy],
                ],
                col,
                1.5,
              );
            } else dot(6, yy, 1.15, '#387962');
            rect(11, yy - 0.8, 10 + ((j * 17) % 13), 1.52, '#cfe0d9');
            rect(w - 11, yy - 0.8, 8, 1.52, '#87cca952');
            rect(w - 11, yy - 0.8, 8 * progress, 1.52, col);
          }
        } else if (mode === 'typing') {
          rect(0, 5, 8, h - 5, '#102d30');
          const frame = t * 2.45,
            index = floor(frame);
          c.save();
          c.beginPath();
          c.rect(0, 5, w, h - 5);
          c.clip();
          for (let j = 0; j < 11; j++) {
            const m = j + index,
              yy = 5.7 + ((j - ease(frame - index, 0.67, 1)) * (h - 5)) / 10;
            rect(1, yy, 3 + (m % 4), 1.1, '#578373');
            let start = 10 + (m % 4) * 2.6;
            for (let k = 0; k < 2 + (m % 3); k++) {
              const len = 3 + ((m * 11 + k * 7) % 9),
                f = j === 10 ? clip((frame - index) * 5 - k) : 1;
              rect(
                start,
                yy,
                len * f,
                1.64,
                ['#ec9365', '#f4cd6c', '#77c2a0', '#dbeadb', '#8abfd9'][(m + k * 2) % 5],
              );
              start += len + 2;
            }
          }
          c.restore();
          rect(w - 3, h - 5, 1.7, 2.2, col);
        } else if (mode === 'reading') {
          // A highlight walks down a page of results in step with the eyes.
          const k = cycle(t, 6) * 6,
            at = floor(k);
          for (let j = 0; j < 6; j++) {
            const yy = 7.4 + (j * (h - 7)) / 6,
              len = w * (0.55 + 0.32 * (((j * 7) % 5) / 5));
            if (j === at) {
              rect(2.5, yy - 1.5, w - 5, 4.2, '#ffd98a30');
              rect(4, yy + 2, len * ease(k - at, 0.08, 0.86), 0.7, col);
            }
            rect(4, yy, len, 1.4, j === at ? '#fff2c9' : '#9dbfae90');
          }
        } else if (mode === 'thinking') {
          for (let j = 0; j < 3; j++) {
            const f = 0.5 + 0.5 * sin(t * 2.6 - j * 0.95);
            c.globalAlpha = 0.35 + 0.6 * f;
            dot(w * (0.34 + 0.16 * j), h * 0.55 - f * 1.6, 2.05 + 0.65 * f, col);
          }
          c.globalAlpha = 1;
        } else if (mode === 'working') {
          // Neutral progress. The host has not said which kind of work it is.
          for (let j = 0; j < 3; j++) rect(4, 9 + j * 3.6, w * (0.62 - 0.13 * j), 1.4, '#cfe0d966');
          rect(4, h - 6.4, w - 8, 1.9, '#87cca938');
          const x = (0.5 - 0.5 * cos(t * 1.15)) * (w - 8) * 0.72;
          rect(4 + x, h - 6.4, (w - 8) * 0.28, 1.9, col);
        } else if (mode === 'waiting') {
          roundRect(w * 0.16, h * 0.29, w * 0.68, h * 0.54, 2.2, '#594229', col, 0.7);
          rect(w * 0.24, h * 0.39, w * 0.48, 1.75, '#ffedbd');
          rect(w * 0.24, h * 0.5, w * 0.34, 1.25, '#fff0ca9c');
          rect(w * 0.49, h * 0.65, w * 0.17, h * 0.095, col);
          rect(w * 0.27, h * 0.65, w * 0.17, h * 0.095, '#9b7d4e');
        } else if (mode === 'failed') {
          const x = w * 0.28,
            y = h * 0.56;
          dot(x, y, 7.5, '#8c3838');
          line(
            [
              [x - 3, y - 3],
              [x + 3, y + 3],
            ],
            '#ffe8d8',
            2,
          );
          line(
            [
              [x + 3, y - 3],
              [x - 3, y + 3],
            ],
            '#ffe8d8',
            2,
          );
          for (let j = 0; j < 3; j++)
            rect(w * 0.51, y - 5 + j * 4, w * (0.35 - j * 0.055), 1.8, j ? '#eb8d81' : '#ffcfbf');
        } else if (mode === 'offline') {
          rect(w * 0.36, h * 0.55, w * 0.28, 1.6, '#8c9693');
        } else {
          const done = mode === 'complete';
          c.globalAlpha = done ? 0.9 : 0.47;
          for (let j = 0; j < 4; j++) {
            const yy = row(j) - 0.3;
            if (done || i === 1) check(6, yy, done ? col : '#a1f1b3');
            else rect(4, yy, 4, 1.15, '#a9c1c4');
            rect(11, yy - 0.4, 10 + ((7 * j + 7) % 15), 1.3, done ? '#dfe9cf' : '#98b0b6');
            rect(w - 10, yy - 0.4, 6, 1.3, col);
          }
          c.globalAlpha = 1;
        }
      });
    }
    function actor(id, s, now, still, mini = null) {
      const { at, dir, scale: seatScale } = mini ? { at: [48, 68], dir: -1, scale: 1.115 } : seats[id],
        // Give the faces a little extra presence at strip resolution.
        scale = plan.strip && !mini ? seatScale * 1.18 : seatScale,
        laptop = !mini && id >= 2;
      const bot = robotFor({ id: s.id, seat: id, house: s.house }),
        { coat, ...look } = lookOf(bot);
      const mode = robotMode(s);
      const age = still ? 18 : max(0, now - s.start),
        t = still ? 1.83 : age * bot.tempo + bot.phase * 23,
        // Blinks and glances continue across activity changes.
        life = now * bot.tempo + bot.phase * 97;
      const rig = mini ? littleRig : rigs[id],
        prop = mini ? (mini.hello ? 'hello' : mini.action) : '';
      if (rig.state !== s || rig.prop !== prop) {
        rig.state = s;
        rig.prop = prop;
        rig.changed = now;
        rig.from = rig.pose || {};
        rig.pose = {};
      }
      const failed = mode === 'failed',
        waiting = mode === 'waiting',
        thinking = mode === 'thinking',
        reading = mode === 'reading',
        shell = mode === 'shell',
        typing = mode === 'typing',
        working = mode === 'working';
      const mix = still ? 1 : ease(now - rig.changed, 0, failed ? 0.105 : 0.28);
      function joint(name, to) {
        const start = rig.from[name];
        const position = mix === 1 || !start ? to : mixAll(start, to, mix);
        rig.pose[name] = position;
        return position;
      }
      const tone = toneOf(s);
      const { dark, edge, shell: porcelain, side: metal } = coat;
      const slow = sin((tau * t) / 3.9),
        breath = sin((tau * t) / 3.25);
      const cheer = still || mode !== 'complete' ? 0 : cheerAt(age, s.entered);
      const hop = cheer * abs(sin(age * 5.2)) * 3;
      const rest = still || !(mode === 'idle' || mode === 'complete') || prop === 'hello' ? null : idleAt(bot, life);
      const resting = (act) => (rest?.act === act ? rest.amount * (1 - cheer) : 0);
      const free = !mini || prop === 'rest';
      const nod = prop === 'nap' ? 1 : free && mode === 'idle' ? resting('nod') : 0,
        stretch = free ? resting('stretch') : 0;
      const fault = failed && !still ? faultAt(bot, life) : { glitch: 0, side: 1, scratch: failed ? 1 : 0 };
      const gaze = still ? [0, 0] : gazeAt(bot, life);
      if (resting('glance')) {
        gaze[0] += (rest.side - gaze[0]) * rest.amount;
        gaze[1] *= 1 - rest.amount;
      }
      // Bursts of keystrokes with uneven gaps, at each bot's own speed.
      const beatRate = typing ? 3.1 : shell ? 2.6 : 0.62;
      const tap = cos(tau * t * beatRate),
        beat = sin(tau * t * beatRate);
      const run = cycle(t, 4.6);
      const pressing = still
        ? 1
        : typing
          ? 1 - ease(cycle(t, 5.3), 0.78, 0.82) + ease(cycle(t, 5.3), 0.94, 0.98)
          : shell
            ? 1 - ease(run, 0.24, 0.29) + ease(run, 0.95, 1)
            : 0.32;
      const strike1 = max(0, tap) * 3.8 * pressing,
        strike2 = max(0, -tap) * 3.8 * pressing;
      // Reading moves in short fixations along a line, then returns.
      const page = still ? 0.4 : cycle(t, 1.7),
        sweep = page < 0.84 ? -1 + (2 * (floor(page * 6) + ease(cycle(page, 1 / 6), 0, 0.34))) / 5 : 1 - 2 * ease(page, 0.84, 0.97);
      const wavePhase = s.entered ? 0 : bot.phase * 4.4;
      const waveC = cycle(age * bot.tempo + wavePhase, 4.4) * 4.4;
      const wave = 0.5 + 0.5 * cos(8.3 * waveC),
        waving = 1 - ease(waveC, 1.18, 1.63) + ease(waveC, 4.04, 4.4);
      const bump = still || !s.entered ? 0 : (1 - ease(age, 0.02, 0.56)) * sin(age * PI * 2.9);
      const recoil = failed ? bump * 6 : 0;
      const flinch = failed && !still && s.entered ? (1 - ease(age, 0.02, 0.7)) * sin(age * 39) : 0;
      const jolt = fault.glitch * fault.side;
      const drinking = prop === 'tea' ? mini.sip : 0;
      const smiling = s.house || cheer > 0.05 || (mini && (mini.hello || prop === 'pet' || drinking > 0.74));
      let lean = 0,
        bounce = 0.6 + breath * 0.8,
        tilt = -0.04 + 0.02 * slow;
      if (typing) {
        lean = -2.6;
        bounce = (0.6 * tap + 0.4 * sin(t * 5)) * pressing;
        tilt = -0.062 + 0.02 * slow + 0.022 * beat * pressing;
      } else if (thinking) {
        lean = 1.6 + 0.5 * slow;
        bounce = -0.4 + 0.8 * breath;
        tilt = 0.115 + 0.045 * slow;
      } else if (reading) {
        lean = -2.2 + 0.35 * sweep;
        bounce = 0.4 + 0.5 * breath;
        tilt = -0.05 + 0.03 * sweep;
      } else if (shell) {
        // Lean in to type the command, then sit back and watch it run.
        lean = -2.7 + 3.4 * (1 - pressing);
        bounce = 0.6 * tap * pressing + 0.5 * breath;
        tilt = -0.07 + 0.1 * (1 - pressing) + 0.015 * slow;
      } else if (working) {
        lean = -1.2 + 0.5 * slow;
        bounce = 0.5 * breath + 0.25 * tap;
      } else if (waiting) {
        lean = 1.3;
        bounce = -1.6 - 0.9 * breath;
        tilt = 0.131 + 0.048 * slow + 0.055 * waving * wave;
      } else if (failed) {
        lean = -0.6 + jolt * 1.5;
        bounce = 2.06 + 0.4 * slow;
        tilt = -0.17 + 0.014 * slow + 0.12 * fault.scratch + 0.05 * jolt;
      } else if (mode === 'idle' || mode === 'complete') {
        const sleepy = still && mode === 'idle' ? 0.6 : nod;
        lean = -0.4 - 1.6 * sleepy + gaze[0] * 1.1 * resting('glance');
        bounce = 0.8 + breath * 0.9 + 4 * sleepy - 2.6 * stretch;
        tilt = -0.03 - 0.2 * sleepy + 0.03 * breath * (1 - sleepy) + 0.09 * gaze[0] * resting('glance') + 0.07 * stretch;
      }
      if (smiling) {
        lean = 1.74;
        bounce = -2 + breath * 0.75;
        tilt = -0.105 + 0.062 * slow + 0.07 * cheer * sin(age * 5.2);
      }
      const [dx, dy, pitch] = joint('neck', [
        lean + flinch * 2.6 + recoil * 0.43,
        bounce - recoil - (typing ? 1.5 * bump : 0),
        tilt + flinch * 0.074,
      ]);
      c.save();
      if (laptop && id === 2 && !grow) {
        Path(
          [
            [313, 202],
            [415, 202],
            [415, 316],
            [374, 308.4],
            [344.8, 294.25],
            [336, 298],
            [313, 298],
          ],
          true,
        );
        c.clip();
      }
      c.translate(...at);
      c.scale(scale * dir, scale);
      // Feet stay planted while the torso follows the neck. A cheer lifts both.
      ellipse(-8, -hop * 0.55, 6, 3.2, dark, -0.24);
      ellipse(9, 0.85 - hop * 0.55, 6, 3, dark, 0.18);
      c.translate(0, -hop);
      c.save();
      c.translate(dx * 0.55, dy * 0.38);
      c.fillStyle = grad(-14, -19, 11, -6, metal, porcelain, metal);
      c.fill(path(look.body));
      draw(
        [
          [look.body, null, 'edge', 0.75],
          [look.bodyPlate, 'accent', 'edge', 0.65],
          [chestTrim, null, 'trim', 1.1],
        ],
        coat,
      );
      chest(bot, mode, t, tone, still);
      ellipse(-1, -18.2, 13, 3.6, '#321a1359');
      c.restore();
      // Two linked segments with a piston in the forearm. Each wrist follows
      // its own contact point on the keys or a short arc around the elbow.
      function hand(side, ex, ey, hx, hy, raised = false) {
        [ex, ey, hx, hy] = joint(side, [ex, ey, hx, hy]);
        const base = [side * 10.6 + 0.55 * dx, -13 + 0.38 * dy],
          elbow = [ex, ey],
          wrist = [hx, hy];
        dot(...base, 4.16, dark);
        line([base, elbow, wrist], edge, 6.4);
        line([base, elbow], metal, 5.65);
        line([base, elbow], porcelain, 3.4);
        dot(ex, ey, 3.42, dark);
        dot(ex, ey, 1.93, coat.accent);
        line([elbow, wrist], dark, 4.73);
        const mid = [ex + (hx - ex) * 0.22, ey + (hy - ey) * 0.22];
        line([mid, wrist], metal, 5.58);
        line([mid, wrist], porcelain, 3.44);
        c.save();
        c.translate(hx, hy);
        c.rotate(Math.atan2(hy - ey, hx - ex) + PI / 2);
        ellipse(0, -0.8, 4.2, 3.77, porcelain, 0, edge, 0.78);
        roundRect(-3.85, -1.36, 7.7, 2.82, 1, dark);
        if (raised && mix > 0.33) {
          for (let i = -1; i <= 1; i++) {
            const k = i * 2.72;
            line(
              [
                [k * 0.8, -2],
                [k * 1.28, -6 + (i ? 1 : 0)],
              ],
              dark,
              2.87,
            );
            dot(k * 1.28, -6 + (i ? 1 : 0), 1.07, porcelain);
          }
          line(
            [
              [2.7, -1.3],
              [5.5, -2.8],
            ],
            porcelain,
            1.8,
          );
        } else {
          for (let i = -1; i < 2; i++) dot(i * 2.2, -3.63, 1.26, dark);
        }
        c.restore();
      }
      // Hands that touch the head are drawn after it.
      const front = [];
      const chinTap = still ? 0 : max(0, sin(tau * t * 1.45)) * ease(cycle(t, 3.7), 0.42, 0.5) * (1 - ease(cycle(t, 3.7), 0.86, 0.94));
      const toChin = () => hand(1, 17.6, -9.5, 7.2 + dx, -17.4 + dy * 0.8 + 2.3 * chinTap);
      function scratchHead(from) {
        const rub = still ? 0 : sin(tau * t * 2.1) * 1.9 * fault.scratch;
        const k = fault.scratch;
        // The elbow swings out before the hand reaches the crown.
        const to = [23.4, -22.5, 15.4 + rub, -41.5 + dy - 0.7 * rub];
        const out = mixAll(from, [24, -12, 25.5, -22], min(1, k * 2));
        const pose = k < 0.5 ? out : mixAll(out, to, k * 2 - 1);
        if (k > 0.5) front.push(() => hand(1, ...pose, true));
        else hand(1, ...pose);
      }
      function relax(left, right) {
        // A cheer has both arms up and waving. A stretch opens them slowly.
        const up = max(cheer, stretch),
          sway = cheer * 2.4 * sin(age * 10.4);
        hand(-1, ...mixAll(left, [-22.4, -20.5, -24.4 + sway, -34 - 1.6 * stretch], up), up > 0.55);
        hand(1, ...mixAll(right, [22.4, -20.5, 24.4 + sway, -34 - 1.6 * stretch], up), up > 0.55);
      }
      if (mini) {
        const f = mini.clock;
        if (prop === 'wave' || prop === 'hello') {
          const wave = 0.55 + 0.49 * sin(9.1 * f) * (0.76 + 0.2 * cos(f));
          hand(-1, -22.4, -15, -22.4 - 11.5 * sin(wave), -15 - 11.5 * cos(wave), true);
          hand(1, 16.3, -7.4, 13.6, -4.8);
        } else if (prop === 'tea') {
          for (let a of [-1, 1]) hand(a, 16 * a, -6 - drinking * 6, 9.1 * a - 3, -9 - drinking * 12.3);
        } else if (prop === 'read' || prop === 'mail') {
          for (let a of [-1, 1]) hand(a, 17.3 * a, -5.56, 14.2 * a, -10.45 - breath);
        } else if (prop === 'pet') {
          hand(-1, -15.6, -7.7, -21.6 + 2.6 * sin(f * 5), -16.45 - cos(f * 5));
          hand(1, 16.8, -6, 11, -3.8);
        } else if (prop === 'notes') {
          hand(-1, -16, -7, -11 + sin(f * 12) * 1.8, -20.2 + 10 * cycle(f, 3.24));
          hand(1, 15.8, -8, 10, -6);
        } else if (prop === 'repair' || prop === 'inspect') {
          hand(1, 17, -11, 22 + sin(f * 3.2) * 1.82, -14 + 1.25 * sin(f * 3.45));
          hand(-1, -15.2, -7, -17.65, -9.16);
        } else if (prop === 'think') {
          hand(-1, -14, -6, -9.5, -4 + breath * 0.57);
          front.push(toChin);
        } else if (prop === 'scratch') {
          hand(-1, -15.5, -6, -12, -3.6 + breath * 0.4);
          scratchHead([15, -6, 9.6, -4]);
        } else if (prop === 'type' || prop === 'shell' || prop === 'work') {
          hand(1, 15, -6, 7 + 1.6 * slow * pressing, -6 - strike2);
          hand(-1, -18, -7, -14 + 1.6 * sin(t * 2.3) * pressing, -6 - strike1);
        } else relax([-14, -6, -10.5, -4 + breath * 0.57], [15, -6, 9.6, -4 + breath * 0.6]);
      } else {
        const drift = 2 * sin(t * 2.3) * pressing;
        if (typing || shell || working) {
          if (laptop) hand(-1, -14, -4, -10 + drift * 0.6, -6 - strike1);
          else hand(-1, -21, -14 + 0.45 * strike1, -30 + drift, (id === 0 ? -24 : -27) - strike1);
          if (laptop) hand(1, 15.5, -6, 8.2 - drift * 0.5, -5 - strike2);
          else hand(1, 11.4, -3, -6 - drift * 0.4, -7.6 - strike2);
        } else if (thinking) {
          hand(-1, -15, -6, -10.5, -3 + breath * 0.5);
          front.push(toChin);
        } else if (reading) {
          // One hand scrolls while the other keeps its place.
          const scroll = still ? 0 : 1.7 * sin(PI * clip((page - 0.8) * 5));
          if (laptop) hand(-1, -14.5, -5, -11, -5 + scroll);
          else hand(-1, -21, -13, -29, (id === 0 ? -23 : -26) + scroll);
          hand(1, 15, -6, 9.6, -3 + breath * 0.4);
        } else if (waiting) {
          const ax = -22.7,
            ay = -16.3;
          const phase = 0.57 + 0.18 * slow + 0.48 * waving * sin(9.45 * waveC);
          hand(-1, ax, ay, ax - 12.5 * sin(phase), ay - 12.5 * cos(phase), true);
          hand(1, 16.8, -9, 11, -5.5 + 0.9 * slow);
        } else if (failed) {
          hand(-1, -16.6, -9 - recoil, -18 + flinch, -1 - recoil * 1.17);
          scratchHead([15, -9 - recoil, 17.4, -1.15 - recoil]);
        } else relax([-16, -7, -10.5, -2 + breath * 0.65], [15, -6, 9.6, -1.45 + breath * 0.65]);
      }
      // The head pivots on the neck. The faceplate turns inside its shell.
      c.save();
      c.translate(dx, -20 + dy);
      c.rotate(pitch);
      c.translate(0, 20);
      const swing = typing
        ? 1.3 * beat * pressing
        : waiting
          ? 2.1 * sin(t * 4)
          : failed
            ? 3 * flinch + 2.4 * jolt - 0.7
            : 0.8 * slow + cheer * 2 * sin(age * 10.4);
      const { topper } = look,
        [lx, ly, lr] = topper.light;
      c.save();
      c.translate(topper.x, topper.y);
      c.rotate(swing * 0.075);
      draw(topper.parts, coat);
      const pulse = 0.5 + 0.5 * sin((thinking ? 2.5 : typing ? 5.2 : 3.4) * t);
      glow(lx, ly, thinking ? 11 + 4 * pulse : 10, thinking ? 11 + 4 * pulse : 10, tone, mode === 'idle' ? 0.14 : 0.34 + 0.3 * pulse);
      dot(lx, ly, lr + 0.72, dark);
      dot(lx, ly, lr, tone);
      dot(lx - lr * 0.34, ly - lr * 0.38, lr * 0.38, '#fffad5');
      if (fault.glitch) {
        // Two small sparks from the loose connection.
        c.globalAlpha = fault.glitch;
        for (const a of [-2.5, -0.75]) {
          const r = lr + 2.4 + 3 * fault.glitch;
          line(
            [
              [lx + r * cos(a), ly + r * sin(a)],
              [lx + (r + 2) * cos(a + 0.28), ly + (r + 2) * sin(a + 0.28)],
              [lx + (r + 3.8) * cos(a - 0.05), ly + (r + 3.8) * sin(a - 0.05)],
            ],
            '#ffc46b',
            1.3,
          );
        }
      }
      c.restore();
      c.fillStyle = grad(-10, -46, 2, -14, porcelain, coat.plate, metal, coat.sideDark);
      c.fill(path(look.shell));
      draw([[look.shell, null, 'edge', 0.84]], coat);
      const turn = typing || shell ? -1.45 : reading ? -1.1 + 0.4 * sweep : waiting ? 1.35 : thinking ? 0.9 : 0.43 + 0.9 * gaze[0];
      const face = joint('visor', [
        turn,
        typing || shell || reading ? 0.68 : failed ? 1.44 : (nod || (still && mode === 'idle')) ? 1.5 * (nod || 1) : -0.2,
      ]);
      c.save();
      c.translate(...face);
      c.fillStyle = grad(0, -45, 0, -21, porcelain, coat.plate);
      c.fill(path(look.plate));
      if (look.chin) draw([[look.chin, null, 'sideDark', 1]], coat);
      c.fillStyle = grad(-7, -43, 6, -23, coat.glass, coat.glassDeep);
      c.fill(path(look.screen));
      draw([[look.screen, null, 'dark', 1.32]], coat);
      line(
        [
          [-9, -39.4],
          [0.5, -39.4],
        ],
        '#e6f3e45d',
        0.98,
      );
      let mood = smiling ? 'happy' : restMood[mode],
        lookX = gaze[0] * 1.5,
        lookY = gaze[1];
      if (!smiling && !still && mode === 'idle') mood = nod > 0.45 || stretch > 0.4 ? 'sleepy' : 'relax';
      if (!smiling && mode === 'complete' && !still) mood = stretch > 0.4 ? 'sleepy' : age < 6 && s.entered ? 'happy' : 'relax';
      if (typing) [lookX, lookY] = [0.9 * sin(t * 2.5), 0.9];
      else if (reading) [lookX, lookY] = [2 * sweep, 0.5 + 0.5 * sin((tau * t) / 6.8)];
      else if (thinking) [lookX, lookY] = [1.5 + 0.5 * slow, -1.9 + 0.3 * breath];
      else if (shell) [lookX, lookY] = [-0.6 + 1.4 * (1 - pressing) * sin(t * 2.2), 0.4];
      else if (waiting) [lookX, lookY] = [0.8 * slow, -1];
      else if (failed) [lookX, lookY] = [jolt * 1.6, 0];
      if (thinking) glow(-2.5, -32.4, 15 + 2 * pulse, 11 + 1.5 * pulse, tone, 0.1 + 0.16 * pulse);
      if (fault.glitch) {
        // A displaced echo of the eyes, clipped by the edges of the glass.
        c.save();
        c.clip(path(look.screen));
        c.globalAlpha = 0.5 * fault.glitch;
        eyesOf(robotFace(bot, mood, lookX - 2.6 * jolt, 1.3 * jolt), '#7fd8df');
        rect(-15, -36 + 6 * jolt, 26, 1.1, '#ffd2c4');
        c.restore();
      }
      for (const k of [-8, 2.9]) glow(k + lookX, -32.2 + lookY, 6.5, 7, tone, failed ? 0.4 : 0.25);
      eyesOf(robotFace(bot, mood, lookX, lookY, still ? 1 : blinkAt(bot, life)), tone);
      if (reading && !still) {
        // Reflected light from the page passes over the glass.
        c.save();
        c.clip(path(look.screen));
        rect(-3.6 + 8.5 * sweep, -42, 2.4, 19, '#f4ffdc17');
        c.restore();
      }
      if (shell && !still && run > 0.29) {
        const f = clip((run - 0.29) / 0.62);
        rect(-9.6, -26.4, 14, 1.2, '#ffffff2b');
        rect(-9.6, -26.4, 14 * f, 1.2, tone);
      }
      for (const [d, color, width, alpha] of robotGear(bot, mood)) {
        c.globalAlpha = alpha;
        draw([width ? [d, null, color, width] : [d, color]], coat);
      }
      c.globalAlpha = 1;
      c.restore();
      draw(look.ears, coat);
      c.restore();
      for (const reach of front) reach();
      c.restore();
      if ((!mini || mini.signs) && !s.unknown && !s.house) signal(id, s, age, t, still, at, dir, scale, nod);
    }
    const chestTrim = 'M-6.5-6.9H4.4';
    function eyesOf(marks, color) {
      for (const [kind, x, y, a, b, r, alpha, width] of marks) {
        if (kind === 'box') {
          const old = c.globalAlpha;
          c.globalAlpha = old * alpha;
          roundRect(x, y, a, b, r, color);
          c.globalAlpha = old;
        } else if (kind === 'ring') ellipse(x, y, a, a, null, 0, color, b);
        else {
          c.beginPath();
          c.moveTo(x, y);
          c.quadraticCurveTo(a, b, r, alpha);
          fill(null, color, width);
        }
      }
    }
    // A small status window, with a different readout on each design.
    function chest(bot, mode, t, tone, still) {
      roundRect(-6.5, -13.2, 11, 5.1, 1.7, '#23332e');
      const busy = !still && ['thinking', 'typing', 'reading', 'shell', 'working'].includes(mode);
      const dim = '#527468',
        rate = mode === 'typing' ? 2.6 : 1.5;
      if (bot.panel === 'dots')
        for (let i = 0; i < 3; i++) dot(-4.1 + 2.98 * i, -10.75, 0.94, busy && i > floor(t * rate) % 4 ? dim : tone);
      else if (bot.panel === 'bars')
        for (let i = 0; i < 4; i++) {
          const n = busy ? 0.9 + 1.2 * (1 + sin(t * (3.1 + i) + i * 2)) : 1 + (i % 2) * 0.9;
          rect(-5 + i * 2.2, -9 - n, 1.35, n, tone);
        }
      else if (bot.panel === 'ring') {
        const r = busy ? t * rate * 1.6 : -0.8;
        ellipse(-1, -10.7, 1.85, 1.85, null, 0, dim, 0.9);
        c.beginPath();
        c.arc(-1, -10.7, 1.85, r, r + (busy ? 2.2 : 5));
        fill(null, tone, 1);
        for (const x of [-4.7, 2.7]) dot(x, -10.7, 0.6, dim);
      } else if (bot.panel === 'grid')
        for (let i = 0; i < 8; i++) {
          const on = busy ? (i * 5 + floor(t * rate)) % 8 < 4 : i % 3 !== 1;
          rect(-5.2 + (i % 4) * 2.25, -12.1 + floor(i / 4) * 1.9, 1.45, 1.2, on ? tone : dim);
        }
      else {
        const x = busy ? -5 + 6.4 * cycle(t, 1.9) : -2.5;
        line(
          [
            [-5.4, -10.6],
            [x, -10.6],
            [x + 0.7, -12.2],
            [x + 1.5, -9.3],
            [x + 2.1, -10.6],
            [3.5, -10.6],
          ],
          tone,
          0.85,
        );
      }
    }
    function signal(id, s, age, t, still, at, dir, scale, doze = 1) {
      const mode = robotMode(s);
      c.save();
      c.translate(...at);
      c.scale(scale, scale);
      if (mode === 'idle') {
        // Zs rise only while the bot is dozing. A still room shows them at rest.
        const level = still ? 1 : ease(doze, 0.35, 0.8);
        for (let j = 0; level && j < 2; j++) {
          const f = still ? 0.23 + 0.436 * j : cycle(t + 1.36 * j, 2.72);
          const x = -dir * (22 + f * 13 + 1.33 * sin(f * 6.28)),
            y = -33 - 16 * f;
          const r = 2.26 + 1.45 * f;
          c.globalAlpha = level * min(1, f * 5, (1 - f) * 5);
          const points = [
            [x - r, y - r],
            [x + r, y - r],
            [x - r, y + r],
            [x + r, y + r],
          ];
          line(points, '#253540dc', 3.55);
          line(points, '#e1f3ff', 1.76);
        }
      } else if (mode === 'complete') {
        const x = -dir * 28.5,
          y = -43 - (still ? 0 : 0.8 * sin(1.6 * t)),
          grown = still || !s.entered ? 1 : ease(age, 0.05, 0.4);
        glow(x, y, 15, 15, '#b9dc7c', 0.25);
        dot(x, y + 0.8, 7.7 * grown, '#34502bbe');
        dot(x, y, 7.4 * grown, '#cfe79a');
        if (grown > 0.5)
          line(
            [
              [x - 3.2, y + 0.1],
              [x - 0.9, y + 2.5],
              [x + 3.5, y - 2.5],
            ],
            '#2f4f2b',
            2,
          );
        if (!still && s.entered && age < cheerLength) confetti(s, id, age);
      } else if (mode === 'thinking') {
        // A quiet thought bubble. Its dots fill one after another.
        const x = -dir * 30,
          y = -47 - (still ? 0 : 1.1 * sin(1.7 * t)),
          cloud = night ? '#e8e3d2' : '#fffaea';
        dot(-dir * 22.4, -36.5, 1.5, cloud);
        dot(-dir * 24.8, -39.7, 2.3, cloud);
        roundRect(x - 9.4, y - 5.7, 18.8, 11.4, 5.7, cloud, '#4b5b5a8c', 0.8);
        for (let j = 0; j < 3; j++) {
          const f = still ? 0.6 : 0.5 + 0.5 * sin(2.7 * t - j * 0.95);
          c.globalAlpha = 0.35 + 0.65 * f;
          dot(x - 4.7 + 4.7 * j, y, 1.15 + 0.5 * f, '#2f7d86');
        }
      } else if (mode === 'waiting') {
        const x = -dir * 29.5,
          y = -47 - 1.78 * sin(3.33 * t);
        const panel = '#ffca62';
        glow(x, y, 18, 19, panel, 0.34);
        dot(x, y + 0.9, 9.53, '#643619be');
        poly(
          [
            [x - 4.6, y + 6],
            [x - 5, y + 12.6],
            [x + 2.8, y + 7],
          ],
          panel,
        );
        dot(x, y, 9.37, panel);
        c.beginPath();
        c.moveTo(x - 2.87, y - 2.48);
        c.bezierCurveTo(x - 2.32, y - 6.13, x + 3.63, y - 5.93, x + 2.72, y - 2.07);
        c.bezierCurveTo(x + 2.43, y - 0.61, x, y - 0.46, x, y + 0.96);
        fill(null, '#4a3418', 1.98);
        dot(x, y + 4.43, 1.18, '#4a3418');
      } else if (mode === 'failed') {
        const x = -dir * 28.4,
          y = -42.8;
        for (let j = 0; j < 2; j++) {
          let f = still ? 0.72 : cycle(t + j * 1.59, 3.18);
          c.globalAlpha = (1 - f) * 0.52;
          const r = 2.17 + 3.78 * f;
          dot(x + dir * (7 + sin(t * 2 + j) * 2.7), y - 1 - f * 12, r, '#f8e5cf');
          dot(x + dir * (8 + cos(t) * 2), y - f * 12 + 3, r * 0.69, '#d3bbaa');
        }
        c.globalAlpha = 1;
        let spark = sin(t * 2.1) * 1.05;
        c.translate(x, y + spark);
        c.rotate(0.11 + 0.064 * sin(t * 3.83));
        glow(0, 0, 18, 18, '#fb6641', 0.29);
        poly(
          [
            [-1, -8],
            [2, -8],
            [10, 6],
            [8.5, 8],
            [-8.5, 8],
            [-10, 6],
          ],
          '#ee6456',
          '#722c27',
          0.85,
        );
        line(
          [
            [0, -3],
            [0, 1],
          ],
          '#fff6d8',
          2.14,
        );
        dot(0, 4.54, 1.15, '#fff6d8');
        if ((s.entered && age < 0.64) || still) {
          let f = still ? 0.24 : age / 0.64;
          c.globalAlpha = 1 - f;
          for (let j = 0; j < 3; j++) {
            let a = j * 0.75 - 2.36;
            line(
              [
                [(11 + f * 6) * cos(a), (11 + f * 6) * sin(a)],
                [(16 + f * 7) * cos(a), (16 + f * 7) * sin(a)],
              ],
              '#ffbd66',
              1.62,
            );
          }
        }
      }
      c.restore();
    }
    function confetti(s, seat, age) {
      const { coat } = lookOf(robotFor({ id: s.id, seat }));
      const colors = [coat.accent, coat.trim, coat.gold, '#fff3cf'];
      for (let j = 0; j < 10; j++) {
        const f = clip((age - 0.04 * (j % 4)) / 1.9);
        if (!f || f === 1) continue;
        const a = -PI * (0.12 + 0.084 * j),
          reach = (24 + ((j * 7) % 11)) * (1 - (1 - f) ** 2);
        c.save();
        c.globalAlpha = min(1, (1 - f) * 2.4);
        c.translate(reach * cos(a), -44 + reach * 0.62 * sin(a) + 24 * f * f);
        c.rotate(j + f * 5 * (j % 2 ? 1 : -1));
        rect(-1.5, -0.8, 3, 1.7, colors[j % 4]);
        c.restore();
      }
    }

    // A single seated character in the chat header. Share the room's joints and face.
    const painter = stage?.getContext('2d');
    if (stage && !painter) throw Error('Canvas unavailable');
    if (painter) {
      painter.setTransform(3, 0, 0, 3, 0, 0);
      painter.lineJoin = 'round';
      painter.lineCap = 'round';
    }
    // Props follow the reported activity. Without one, the bot simply waits at
    // an open laptop instead of pretending to read or write.
    const acts = {
      thinking: ['think'],
      typing: ['type'],
      reading: ['read'],
      shell: ['shell'],
      working: ['work'],
      waiting: ['wave', 'mail'],
      failed: ['scratch', 'repair', 'inspect'],
      complete: ['notes', 'tea', 'pet'],
      idle: ['nap', 'rest', 'pet', 'tea'],
      offline: ['rest'],
    };
    const littleRig = {};
    frame.companion = function (id, s, now, t, still, hello) {
      const old = c;
      c = painter;
      try {
        c.clearRect(0, 0, 100, 80);
        if (s.deskId) {
          minion(s,now,still,{x:50,y:43,scale:1.95});
          return;
        }
        const mode = robotMode(s),
          cheering = !still && mode === 'complete' && s.entered && t < cheerLength;
        const clock = still ? 0.85 : mode === 'complete' && s.entered ? max(0, t - cheerLength) : t;
        const list = acts[mode],
          span = mode === 'idle' ? 6.1 : 5.4;
        const p = clock % span;
        const action = cheering ? 'cheer' : list[floor(clock / span) % list.length];
        // One prop stays put for the whole activity. Longer lists take turns.
        const amount = still ? 1 : ease(list.length === 1 ? clock : p, 0, 0.26) * (list.length === 1 ? 1 : 1 - ease(p, span - 0.28, span));
        const sip = ease(p, 0.65, 1.6) * (1 - ease(p, 2.73, 3.55));
        const signs = !hello && ['think', 'rest', 'cheer'].includes(action);
        const pose = { action, sip, hello: !still && hello, clock, signs };
        const accent = robotTone[mode];
        glow(49, 72, 45, 6, '#412709', night ? 0.45 : 0.26);
        if (night) glow(47, 43, 54, 43, '#efa638', 0.06);
        roundRect(9, 62.5, 82, 9, 3.6, '#67482d', '#412e25', 0.65);
        roundRect(9, 62.7, 82, 7.3, 3.3, grad(9, 66, 90, 65, '#ad6434', '#e0ab63', '#97653d'));
        line(
          [
            [13, 68],
            [84, 68],
          ],
          '#f6d69855',
          0.82,
        );
        actor(id, s, now, still, pose);
        roundRect(
          9,
          66.1,
          82,
          5.3,
          2.2,
          grad(11, 68, 11, 71, '#c68955', '#996138', '#694025'),
          '#493322ad',
          0.74,
        );
        line(
          [
            [11, 66.9],
            [88, 66.9],
          ],
          '#ffd9a1',
          0.8,
        );
        for (let x of [14, 86]) dot(x, 69, 0.88, '#513922');
        if (action !== 'repair') fern();
        c.save();
        c.translate(0, 4 * (1 - amount));
        c.globalAlpha = amount;
        if (action === 'type' || action === 'shell' || action === 'work') laptopProp(clock, accent, action, still);
        if (action === 'tea') tea(p, clock, hello ? 0 : sip);
        if (action === 'read') book(p, clock);
        if (action === 'notes') pad(clock);
        if (action === 'nap' || action === 'pet') cat(clock, action === 'pet');
        if (action === 'mail') letter(clock);
        if (action === 'wave' && !hello) signal(id, s, clock, clock, still, [48, 68], -1, 1.08);
        if (action === 'repair' || action === 'inspect') fixer(clock, action === 'repair', hello);
        c.restore();
        if (hello) {
          const y = 16 + sin(t * 3) * 1.62;
          c.beginPath();
          c.moveTo(79, y + 6);
          c.bezierCurveTo(65, y - 2, 76, y - 9, 79, y - 4);
          c.bezierCurveTo(82, y - 9, 93, y - 2, 79, y + 6);
          fill('#df7145', '#9b442b', 0.86);
          ellipse(76, y - 2, 0.9, 1.5, '#ffdcc4', 0.52);
        }
      } finally {
        c = old;
      }
    };
    function fern() {
      ellipse(16, 65, 10, 2, '#4d311458');
      for (let [x, y, a, col] of [
        [12, 49, -0.66, '#5c8645'],
        [20, 50, 0.7, '#516e38'],
        [16, 46, 0.13, '#8fa64d'],
        [10, 53, -1.04, '#386046'],
        [20, 54, 1.18, '#689240'],
      ]) {
        line(
          [
            [16, 58],
            [x, y],
          ],
          '#50653c',
          1.4,
        );
        ellipse(x, y, 2.38, 5.85, col, a, '#243927ad', 0.69);
        line(
          [
            [x, y],
            [x - 2.5 * sin(a), y + 2.5 * cos(a)],
          ],
          '#e0d48889',
          0.68,
        );
      }
      poly(
        [
          [9.8, 57.1],
          [22.4, 57.1],
          [20.8, 65.1],
          [11.4, 65.1],
        ],
        '#ba5a35',
        '#673819',
        0.81,
      );
      roundRect(9, 55.4, 14.3, 3.22, 1.22, '#e29865', '#713c1e', 0.84);
      line(
        [
          [12.54, 59.6],
          [13.19, 63.2],
        ],
        '#faaf71',
        1,
      );
    }
    function laptopProp(t, color, action, still) {
      ellipse(62.3, 65, 25, 2.21, '#3a281888');
      roundRect(34, 63.29, 45, 3.04, 1.15, '#233a34', '#22312e', 0.76);
      c.save();
      c.translate(49, 46.5);
      c.transform(1, 0, -0.17, 1, 0, 0);
      roundRect(0, 0, 35, 18.75, 2.49, grad(0, 0, 34, 18, '#53716a', '#26433e'), '#192f29', 1.13);
      line(
        [
          [3, 0.9],
          [32, 0.9],
        ],
        '#bde9d88a',
        0.76,
      );
      if (action === 'shell') {
        // A prompt on the lid, with a cursor that keeps a calm rhythm.
        line(
          [
            [10.5, 5.6],
            [14.5, 9.2],
            [10.5, 12.8],
          ],
          '#f9eec6',
          1.7,
        );
        c.save();
        c.globalAlpha *= still ? 1 : 0.35 + 0.65 * ease(0.5 + 0.5 * sin(t * 5), 0.2, 0.7);
        rect(17, 11.8, 6.5, 1.8, '#ffbd4d');
        c.restore();
      } else {
        ellipse(17.5, 9.4, 3.83, 3.83, null, 0, '#f9eec6', 1.62);
        dot(20.7, 12.44, 1.87, '#ffbd4d');
      }
      dot(31, 15.9, 1.07, color);
      glow(31, 15.9, 4, 3, color, 0.42);
      c.restore();
      if (action !== 'type') return;
      for (let i = 0; i < 2; i++) {
        let u = cycle(t + 0.31 * i, 0.84);
        c.save();
        c.globalAlpha *= sin(u * PI) * 0.8;
        line(
          [
            [78 + i * 5, 40 - u * 3],
            [80 + i * 6, 37 - u * 4],
          ],
          night ? '#fed379' : '#2f725b',
          1.59,
        );
        c.restore();
      }
    }
    function tea(p, t, sip) {
      const x = 52 + 2 * sin(t * 2),
        y = 56 - 15 * sip;
      c.save();
      c.translate(x, y);
      c.rotate(0.14 * sip);
      ellipse(-9, 0.2, 5.5, 5.41, null, 0, '#623524', 4.1);
      ellipse(-9, 0.2, 5.5, 5.41, null, 0, '#e57e46', 2.6);
      roundRect(-9, -5.7, 18, 14, 3.6, grad(-8, 0, 9, 0, '#be4d2e', '#f08d48', '#bf4d32'), '#703220', 1.05);
      ellipse(0, -5.41, 8.7, 2.34, '#ffcea2', 0, '#7e4228', 0.97);
      ellipse(0, -5, 7.38, 1.4, '#75422e');
      line(
        [
          [-3, 0],
          [0, 3.26],
          [3, 0],
        ],
        '#ffefc4',
        2.71,
      );
      for (let i of [-1, 1]) {
        let u = cycle(t + i * 0.36, 1.42);
        c.save();
        c.globalAlpha *= sin(u * PI) * 0.8;
        const a = i * 3,
          b = -8 - u * 9;
        c.beginPath();
        c.moveTo(a, b);
        c.bezierCurveTo(a - 4, b - 3, a + 4, b - 5, a, b - 9);
        fill(null, night ? '#e9ebd9' : '#91aaa0', 1.41);
        c.restore();
      }
      c.restore();
    }
    function book(p, t) {
      c.save();
      c.translate(49, 57.25 + 1.16 * sin(2.4 * t));
      const page = '#fff2c6',
        rim = '#a44c25';
      for (let side of [-1, 1]) {
        c.save();
        c.scale(side, 1);
        poly(
          [
            [-1, -6],
            [18, -12],
            [17, 4],
            [0, 9],
          ],
          '#bb5b36',
          '#693724',
          1.08,
        );
        poly(
          [
            [0, -7],
            [16, -12],
            [15, -9],
            [0, -4],
          ],
          page,
          rim,
          0.63,
        );
        line(
          [
            [5, -3],
            [13, -5.4],
          ],
          '#f0c067',
          1.02,
        );
        line(
          [
            [5, 0],
            [10, -1.52],
          ],
          '#e8ac61',
          1.02,
        );
        c.restore();
      }
      let turn = ease(cycle(t, 2.27), 0.3, 0.66);
      if (turn > 0 && turn < 1) {
        let u = cos(PI * turn),
          lift = sin(PI * turn);
        poly(
          [
            [0, -6.5],
            [16 * u, -11 - 8 * lift],
            [14 * u, -9 - 6 * lift],
            [0, -4.3],
          ],
          page,
          '#9a754f',
          0.75,
        );
      }
      line(
        [
          [0, -5],
          [0, 8.4],
        ],
        '#763b22',
        1.78,
      );
      poly(
        [
          [-14, -11],
          [-10, -10],
          [-10, -5],
          [-12, -6],
          [-14, -5.4],
        ],
        '#288071',
      );
      c.restore();
    }
    function pad(t) {
      const k = cycle(t, 3.24) * 3,
        y = 51 + 4.15 * k;
      c.save();
      c.translate(48, 55);
      c.rotate(0.13);
      roundRect(-12, -10.3, 23.7, 21.5, 2.56, '#8c542d', '#53361a', 0.75);
      roundRect(-10.4, -8.8, 20.62, 18.53, 0.72, '#f9efcc');
      roundRect(-5.32, -12, 10.64, 4.66, 1.17, '#6d7873', '#39463c', 0.68);
      for (let i = 0; i < 3; i++) {
        const z = i * 4.15 - 3.8;
        rect(-2, z, 8.4, 1, '#7c8069');
        if (k >= i + 0.43)
          line(
            [
              [-8.5, z],
              [-7, z + 1.41],
              [-4.8, z - 1.42],
            ],
            '#327855',
            1.31,
          );
        else rect(-7.29, z - 0.66, 2, 2, '#91866f');
      }
      c.restore();
      const x = 49 + 2.25 * sin(t * 12);
      line(
        [
          [x, y],
          [x + 12, y - 12],
        ],
        '#643921',
        4.45,
      );
      line(
        [
          [x, y],
          [x + 12, y - 12],
        ],
        '#eab444',
        2.58,
      );
      dot(x + 12, y - 12, 2.17, '#d0674b');
      poly(
        [
          [x - 1.86, y - 1.58],
          [x + 1.64, y + 1.62],
          [x - 4.3, y + 4.34],
        ],
        '#4e422e',
      );
    }
    function cat(t, pet) {
      c.save();
      c.translate(68, 60);
      const lift = 1.13 * sin(t * 2.1);
      ellipse(1, 5.26, 19, 2.06, '#4b301d64');
      c.beginPath();
      c.moveTo(10, 2);
      c.bezierCurveTo(22, 5, 21, -1, 21.61 + lift * 2, -5 + lift);
      fill(null, '#8b462b', 5.4);
      c.strokeStyle = '#ef9b4d';
      c.lineWidth = 3.72;
      c.stroke();
      dot(21.61 + lift * 2, -5 + lift, 1.74, '#ffe5ab');
      ellipse(3, -1 + lift * 0.39, 12, 6.95, '#d97537', 0, '#8f482c', 0.94);
      for (let j = -1; j <= 1; j++) ellipse(4 + j * 3, -5.38 + lift * 0.36, 0.85, 2.28, '#b1512b', 0.34);
      c.translate(-6, pet ? -3 + sin(t * 5) * 0.78 : -1.5 + 0.34 * lift);
      poly(
        [
          [-7, 0],
          [-7.65, -9],
          [-2, -5],
          [2, -5],
          [6.83, -9],
          [7, 0],
        ],
        '#eb9041',
        '#8a4928',
        0.92,
      );
      ellipse(0, 0, 7.43, 5.57, '#eb9041');
      ellipse(0.22, 2.08, 5.93, 3.68, '#fff2cf');
      dot(0.45, 0.81, 0.81, '#b45b35');
      for (let j of [-1, 1])
        line(
          [
            [j * 3.31 - 1.32, -1.33],
            [j * 3.31, -0.57],
            [j * 3.31 + 1.32, -1.33],
          ],
          '#4b3321',
          0.89,
        );
      c.restore();
      if (!pet)
        for (let j = 0; j < 2; j++) {
          let f = cycle(t + j * 1.39, 2.78),
            x = 75 + f * 7,
            y = 33 - f * 14,
            r = 2 + f * 1.5;
          c.save();
          c.globalAlpha *= sin(PI * f);
          line(
            [
              [x - r, y - r],
              [x + r, y - r],
              [x - r, y + r],
              [x + r, y + r],
            ],
            night ? '#c6e0eb' : '#526b7a',
            1.73,
          );
          c.restore();
        }
    }
    function letter(t) {
      c.save();
      c.translate(50, 54 + sin(t * 2) * 1.6);
      c.rotate(0.065 * sin(t * 3.1));
      roundRect(-15, -8.8, 30, 17.4, 2, '#ecd69e', '#986c37', 1.09);
      poly(
        [
          [-14.5, -8.5],
          [14.5, -8.5],
          [0, 2.2],
        ],
        '#fff0c8',
        '#a78353',
        0.84,
      );
      dot(0, 1.72, 3.96, '#d66737');
      line(
        [
          [-1.5, 1],
          [0, 2.68],
          [1.5, 1],
        ],
        '#ffe4bd',
        1.37,
      );
      c.restore();
      const y = 22 + 1.4 * sin(3.1 * t);
      dot(80, y, 9.2, '#ffc357');
      line(
        [
          [76.3, y - 2],
          [79.1, y + 2.07],
          [84.34, y - 3],
        ],
        '#583016',
        2.1,
      );
    }
    function fixer(t, repair, hello) {
      const x = 20 + sin(t * 3.2) * 2,
        y = 47 + 1.25 * sin(3.45 * t);
      roundRect(36, 52, 33, 14.1, 3.6, '#3c4843', '#20312f', 1);
      for (let i = 0; i < 5; i++) rect(39 + i * 3, 56, 1.2, 6, '#899390');
      dot(62, 58.9, 2.51, '#fa7660');
      glow(62, 59, 8, 8, '#ff5c45', 0.35);
      if (repair) {
        c.save();
        c.translate(x, y);
        c.rotate(-0.53 + 0.22 * sin(t * 4.2));
        line(
          [
            [0, 6],
            [0, -10],
          ],
          '#36443f',
          5.82,
        );
        line(
          [
            [0, 6],
            [0, -10],
          ],
          '#a3b6b2',
          3.83,
        );
        c.beginPath();
        c.arc(0, -12, 5.1, -0.74, PI + 0.74);
        fill(null, '#384a47', 5.68);
        c.strokeStyle = '#a3b6b2';
        c.lineWidth = 3.8;
        c.stroke();
        c.restore();
      } else {
        const a = 24 + 7 * sin(2.41 * t),
          b = 36 + 1.42 * cos(2.3 * t);
        line(
          [
            [a - 5, b + 6],
            [x - 2, y + 6],
          ],
          '#4d3922',
          5.5,
        );
        line(
          [
            [a - 5, b + 6],
            [x - 2, y + 6],
          ],
          '#d59a4d',
          3.43,
        );
        ellipse(a, b, 8.8, 8.8, '#80d6e054', 0, '#32483f', 3.11);
        ellipse(a, b, 8.8, 8.8, null, 0, '#e1bf7a', 1.27);
        line(
          [
            [a - 5.3, b - 1],
            [a - 1, b - 5.35],
          ],
          '#feffdb',
          1.27,
        );
      }
      if (!hello) signal(0, { v: 3 }, 2, t, false, [46, 70], -1, 1.04);
    }

    return frame;
  }

  return motionLayer();
}
