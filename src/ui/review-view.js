import { reviewTask } from '../review-task.js';

const id = value => typeof value === 'string' && value.length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const requireValid = valid => { if (!valid) throw Error('Invalid review data'); };

export const turnName = turn => turn === 0 ? 'All retained turns' : 'Turn ' + turn;

export function reviewSessions({sessions}, rows, sessionId) {
  requireValid(Array.isArray(sessions));
  const byId = new Map(rows.map(row => [row.id,row]));
  const seen = new Set(), names = new Map(), choices = [];
  for (const item of sessions) {
    if (sessionId != null && item.sessionId !== sessionId) continue;
    const {sessionId:key,turns} = item;
    requireValid(id(key) && !seen.has(key) && Array.isArray(turns));
    seen.add(key);
    if (!turns.length) continue;
    const numbers = new Set();
    for (const {turn,files} of turns) {
      requireValid(count(turn) && !numbers.has(turn) && count(files));
      numbers.add(turn);
    }
    const row = byId.get(key);
    const label = row ? [row.project?.title,row.title].filter(Boolean).join(' · ') : 'Session ' + key;
    names.set(label,(names.get(label) ?? 0)+1);
    choices.push({sessionId:key,label,turns});
  }
  for (const item of choices) if (names.get(item.label)>1) item.label += ' · ' + item.sessionId;
  return choices;
}

// Reject malformed snapshots before displaying controls. Hunk IDs in an
// inverse patch need not match those in the original comparison.
function checkDiff({files,added,removed}) {
  requireValid(Array.isArray(files) && count(added) && count(removed));
  const paths = new Set(), ids = new Set();
  for (const {file,kind,hunks} of files) {
    requireValid(id(file) && !paths.has(file) && ['added','modified','deleted'].includes(kind));
    paths.add(file);
    requireValid(Array.isArray(hunks) && hunks.length);
    for (const hunk of hunks) {
      requireValid(id(hunk.id) && !ids.has(hunk.id) && id(hunk.header) && Array.isArray(hunk.lines));
      ids.add(hunk.id);
      for (const line of hunk.lines) {
        requireValid(typeof line.text === 'string' && ['add','remove','context'].includes(line.type) &&
          (line.type === 'add' ? line.old === null : count(line.old) && line.old>0) &&
          (line.type === 'remove' ? line.new === null : count(line.new) && line.new>0));
        if (line.type === 'add') added--;
        if (line.type === 'remove') removed--;
      }
    }
  }
  requireValid(added === 0 && removed === 0);
  return paths;
}

export function reviewTurn(sessionId, turn, data) {
  checkDiff(data);
  requireValid(id(sessionId) && count(turn) && data.turn === turn && id(data.revision));
  const {revision,files,added,removed,evidence,managed,canUndo,canFix,stale} = data;
  const fresh = stale === false && files.length > 0;
  return {sessionId,turn,revision,files,added,removed,evidence,managed:managed === true,stale:stale !== false,
    demo:data.demo===true && turn>0 && /^[a-f0-9]{64}$/.test(revision),
    canUndo:fresh && canUndo === true, canFix:fresh && canFix === true && typeof managed === 'boolean'};
}

export function toggleHunks(selected, hunks, checked) {
  const next = new Set(selected);
  for (const {id} of hunks) checked ? next.add(id) : next.delete(id);
  return next;
}

function target({sessionId,turn,revision}) {
  return {sessionId,turn,revision};
}

export function previewRequest(view, selected) {
  const hunks = view.files.flatMap(file => file.hunks.map(h => h.id)).filter(key => selected.has(key));
  requireValid(view.canUndo && !view.stale && hunks.length && hunks.length<=1024 && selected.size===hunks.length);
  return {action:'preview',...target(view),hunks};
}

export function undoRequest(view, selected, preview) {
  const request = previewRequest(view,selected);
  const paths = checkDiff(preview);
  const chosen = view.files.filter(file => file.hunks.some(h => selected.has(h.id)));
  requireValid(id(preview.ticket) && paths.size === chosen.length && chosen.every(item => paths.has(item.file)));
  return {...request,action:'undo',ticket:preview.ticket};
}

export function lineName(line) {
  return line.new === null ? 'old line ' + line.old : 'line ' + line.new;
}

// Keep paths and display text out of requests. Re-resolve every anchor
// against this snapshot for both the clipboard and the confirmation screen.
export function feedback(view, drafts) {
  if (!drafts.length || drafts.length > 12) return null;
  const comments = [], notes = [], seen = new Set();
  let length = 0;
  for (const {hunkId,lineIndex,text} of drafts) {
    const file = view.files.find(f => f.hunks.some(h => h.id === hunkId));
    const line = file?.hunks.find(h => h.id === hunkId).lines[lineIndex];
    const key = JSON.stringify([hunkId,lineIndex]);
    if (!count(lineIndex) || !line || seen.has(key) || typeof text !== 'string' || !text.trim() ||
        /[\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text) || text.length > 500) return null;
    length += text.length;
    if (length>2400) return null;
    comments.push({hunkId,lineIndex,text:text.trim()});
    notes.push(file.file + ' · ' + lineName(line) + '\n' + text.trim());
    seen.add(key);
  }
  return {comments,tooLong:reviewTask(view,comments).length>4000,
    text:['Review feedback · ' + turnName(view.turn),...notes].join('\n\n')};
}

export function fixRequest(view, drafts, requestLimit, minutes) {
  const result = feedback(view,drafts);
  requireValid(view.canFix && !view.stale && result && !result.tooLong && count(requestLimit) && requestLimit >= 3 &&
    requestLimit <= 50 && count(minutes) && minutes >= 1 && minutes <= 60);
  return {action:'fix',...target(view),comments:result.comments,requestLimit,minutes};
}
