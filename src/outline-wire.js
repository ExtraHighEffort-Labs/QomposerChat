// One private copy of the last large turnOutline per *logical control stream*.
// Neither end consults the Session store. A list refresh, removal, history
// snapshot or a consumer mutating a published value cannot change this base.
// Passing a retry callback selects the browser side of the same wire format.
export function orbitOutline(retry) {
  let base, ordinal = 0;
  const limit = 2048;
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const entry = row => row && valid(row.turn) && valid(row.seq) &&
    typeof row.prompt === 'string' && row.prompt.length <= 50 &&
    typeof row.response === 'string' && row.response.length <= 120 &&
    Object.keys(row).length === 4;
  const copy = row => ({...row});

  function remember(id, seq, rows) {
    if (typeof id !== 'string' || !valid(seq) || !Array.isArray(rows) ||
        rows.length < 128 || rows.length > limit) return;
    // Below the DEFLATE history window, full frames can compress *better*
    // than separate small, uncompressed updates. Use a lower bound on bytes.
    let bytes = 0, turn = -1;
    for (const row of rows) {
      if (!entry(row) || row.turn <= turn) return;
      bytes += 44 + row.prompt.length + row.response.length;
      turn = row.turn;
    }
    if (bytes >= 32768) return {id, seq, rows:rows.map(copy)};
  }

  function matches(id, seq, prior, at) {
    return prior && id === prior.id && valid(seq) && seq > prior.seq &&
      (at === prior.rows.length || at === prior.rows.length - 1) && at < limit;
  }

  return frame => {
    ordinal++;
    if (frame?.type === 'baseline') {
      base = undefined;
      const blocks = frame.value.projections, ids = Object.keys(blocks);
      // Never retain a whole multi-session baseline. In that case the first
      // full update for the active chat supplies the dictionary instead.
      if (ids.length === 1) {
        const block = blocks[ids[0]];
        base = remember(ids[0], block.asOfSeq, block.values.turnOutline);
      }
      return frame;
    }
    const delta = retry && frame?.type === 'orbit-outline-v1';
    if (!delta && frame?.type !== 'projection') return frame;
    const {sessionId, seq, changes} = frame;
    const i = Array.isArray(changes) ? changes.findIndex(c => c?.key === 'turnOutline') : -1;
    if (i === -1 || changes.findLastIndex(c => c?.key === 'turnOutline') !== i) {
      if (delta) return retry();
      if (i !== -1) base = undefined;
      return frame;
    }
    const value = changes[i].val;
    function replace(type, val) {
      return {...frame, type, changes:changes.with(i, {...changes[i], val})};
    }

    if (delta) {
      const {at, last, baseSeq, n} = value ?? {};
      // Projection seqs may skip unrelated events. Count frames on this
      // stream only, after authorization, to also detect missing updates.
      if (!matches(sessionId, seq, base, at) || baseSeq !== base.seq || n !== ordinal ||
          !entry(last) || last.turn <= base.rows[at - 1].turn) return retry();
      base.rows[at] = copy(last);
      base.seq = seq;
      return replace('projection', base.rows.map(copy));
    }

    const prior = base;
    base = remember(sessionId, seq, value);
    if (retry || !base || !matches(sessionId, seq, prior, value.length - 1)) return frame;
    const at = value.length - 1;
    for (let j = 0; j < at; j++) {
      const a = prior.rows[j], b = value[j];
      if (a.turn !== b.turn || a.seq !== b.seq || a.prompt !== b.prompt || a.response !== b.response)
        return frame;
    }
    return replace('orbit-outline-v1', {at, last:value[at], baseSeq:prior.seq, n:ordinal});
  };
}
