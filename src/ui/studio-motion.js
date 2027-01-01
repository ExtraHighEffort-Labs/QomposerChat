import { createStudioArt } from './studio-art.js';
import { robotMode } from './studio-robot.js';

// A local clock for the single visible canvas. A hidden room neither advances
// its clock nor schedules a frame. No React updates on the animation path.
export function animateStudio(elements, paint = createStudioArt) {
  const { stage, surface } = elements,
    target = stage ?? surface;
  const draw = paint(elements);
  let seats = [],
    time = 0,
    last,
    frame,
    paused = true,
    visible = true,
    hello = false,
    closed = false;
  function render() {
    if (stage) {
      const bot = seats[0];
      if (bot) draw.companion(bot.seat, bot, time, time - bot.start, paused || bot.unknown, hello);
    } else draw(time, seats, paused);
  }
  function step(now) {
    frame = undefined;
    if (closed || paused || document.hidden || !visible) return;
    last ??= now;
    if (now - last >= 1000 / 30 - 1) {
      time += Math.min(0.07, (now - last) / 1000);
      last = now;
      render();
    }
    frame = requestAnimationFrame(step);
  }
  function sync() {
    if (closed) return;
    if (!visible || document.hidden || paused || !seats.some((s) => s && !s.unknown)) {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = last = undefined;
    } else if (frame === undefined) frame = requestAnimationFrame(step);
  }
  const observer =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          sync();
        });
  observer?.observe(target);
  document.addEventListener('visibilitychange', sync);
  return {
    update(next, still) {
      paused = still;
      const before = seats;
      seats = next.map((item, i) => {
        if (!item) return null;
        const old = before[i];
        if (
          old &&
          old.id === item.id &&
          old.pose === item.pose &&
          old.seat === item.seat &&
          old.deskId === item.deskId &&
          old.activity === item.activity
        )
          return old.spot===item.spot ? old : {...old,spot:item.spot};
        // Celebrate or wave only for a change seen while the room was live.
        // First paint, reconnects and a paused room settle straight into place.
        const last = item.id == null ? null : before.find((bot) => bot?.id === item.id);
        const entered = !still && !!last && !last.unknown && robotMode(last) !== robotMode(item);
        return { ...item, v: item.pose ?? 2, unknown: item.pose == null, start: time, entered };
      });
      render();
      sync();
    },
    wave(value) {
      hello = value;
    },
    dispose() {
      closed = true;
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
      if (frame !== undefined) cancelAnimationFrame(frame);
    },
  };
}
