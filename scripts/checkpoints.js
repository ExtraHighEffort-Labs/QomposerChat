import { getCheckpoint, listCheckpoints, listRecovery } from '../src/checkpoints.js';
import { restoreEntries } from '../src/restore.js';

const usage = 'Usage: qomposerchat checkpoints list | interrupted | show <id> [file] | restore <id> [file] [--apply]';
const summary = ({file,before,afterBytes}) => ({
  file, restore:before === null ? 'remove' : afterBytes === null ? 'recreate' : 'edit',
  beforeBytes:before === null ? null : Buffer.byteLength(before), afterBytes,
});

// Called only by the human CLI dispatcher. No command runs on import.
export async function checkpoints(args,{home,root}) {
  const [action,...rest] = args;
  if (action === 'interrupted' && !rest.length) {
    console.log(JSON.stringify(listRecovery({home,root}),null,2));
    return;
  }
  if (action === 'list' && !rest.length) {
    console.log(JSON.stringify(listCheckpoints({home,root}),null,2));
    return;
  }
  const commit = action === 'restore' && rest.indexOf('--apply') > 0;
  if (commit) rest.splice(rest.indexOf('--apply'),1);
  const [id,file] = rest;
  if (!['show','restore'].includes(action) || !id || rest.length > 2 ||
      rest.some(arg => !arg || arg.startsWith('-'))) throw Error(usage);
  const {at,turn,changes} = getCheckpoint({home,root},id);
  const selected = file === undefined ? changes : changes.filter(entry => entry.file === file);
  if (!selected.length) throw Error('File not in checkpoint');
  if (action === 'restore') await restoreEntries({home,root},selected,commit);
  const status = action === 'show' ? 'show' : commit ? 'restored' : 'dry-run';
  console.log(JSON.stringify({id,at,turn,status,changes:selected.map(summary)},null,2));
}
