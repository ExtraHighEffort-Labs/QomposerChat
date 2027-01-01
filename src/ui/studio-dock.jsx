import { Floor } from './studio-stage.jsx';
import { Glyph, Tool, useVisual } from './studio-shared.jsx';
import { appearance } from './studio-state.js';
import { useVisible } from './session-actions.jsx';

const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');

// One live room, docked above the conversation or filling the workspace. The
// stage stays mounted between the two, so a focused desk keeps its focus.
export function StudioDock({ mode, setMode, showStyles, mention, ...floorProps }) {
  const { studio, view } = floorProps;
  const { paused } = useVisual(studio);
  const desks = useVisible(floorProps.items);
  if (mode === 'hidden') return null;
  const expanded = mode === 'expanded';
  const everyone = desks.flatMap((row) => [row, ...(row.minions ?? [])]);
  const minions = everyone.length - desks.length;
  const working = everyone.some((row) => appearance(row.state).pose === 0);
  return (
    <section className="qc-studio-dock" data-mode={mode} aria-label="Live Studio">
      <div className="qc-dock-head">
        <p className="qc-dock-live" data-working={working || undefined}>
          <i aria-hidden="true" />
          <span>
            <strong>Live Studio<span className="qc-dock-gap"> · </span></strong>
            {desks.length ? plural(desks.length, 'desk') : 'No desks yet'}
            {minions > 0 && ' · ' + plural(minions, 'minion')}
          </span>
        </p>
        <div className="qc-dock-tools" role="group" aria-label="Studio view">
          {showStyles && (
            <button type="button" aria-label="Room style" title="Room style" aria-haspopup="dialog"
              onClick={() => showStyles()}>
              <Glyph name="styles" />
              <span className="qc-dock-word">Style</span>
            </button>
          )}
          <Tool className="qc-dock-motion" name={paused ? 'play' : 'pause'} label={paused ? 'Play motion' : 'Pause motion'}
            run={studio.motion.toggle} />
          <button type="button" onClick={() => setMode(expanded ? 'strip' : 'expanded')}
            title={expanded ? 'Back to chat (Esc)' : 'Expand Studio'}>
            <Glyph name={expanded ? 'chat' : 'expand'} />
            {expanded ? 'Back to chat' : 'Expand'}
          </button>
        </div>
      </div>
      <div className="qc-stage" ref={view.ref}>
        <Floor {...floorProps} mention={mention} panoramic={!expanded} />
      </div>
    </section>
  );
}
