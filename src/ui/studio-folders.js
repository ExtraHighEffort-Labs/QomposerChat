function split(path) {
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
  const end = Math.max(path.lastIndexOf('/'), windows ? path.lastIndexOf('\\') : -1) + 1;
  const tail = path.slice(end);
  if (!end || !tail || tail === '.' || tail === '..') return null;
  return { parent: path.slice(0, end), tail, windows };
}

// Filter an already visible level immediately while waiting for the exact
// lookup. This list is only for suggestions, never for creating or adopting.
export function suggestions(directory, path) {
  const parts = directory && split(path);
  if (!parts) return null;
  const normal = (value) => (parts.windows ? value.replaceAll('\\', '/').toLowerCase() : value).replace(/\/$/, '');
  return normal(parts.parent) === normal(directory.path) ? { directory, filter: parts.tail } : null;
}

// Let the host resolve every complete path, including pasted Windows paths
// with mixed separators. A successful parent lookup only supplies suggestions.
export async function browseFolder(list, path, signal) {
  signal.throwIfAborted();
  try {
    const directory = await list(path, signal);
    signal.throwIfAborted();
    return { directory, filter: '' };
  } catch (error) {
    signal.throwIfAborted();
    if (!path) throw error;
    const parts = split(path);
    if (!parts) throw error;
    const { parent, tail: filter, windows } = parts;
    const directory = await list(parent, signal);
    signal.throwIfAborted();
    // An exact but inaccessible child must never masquerade as a completion.
    const same = (a, b) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
    if (directory.entries.some(({ name }) => same(name, filter))) throw error;
    return { directory, filter };
  }
}

export function folderMatches({ directory, filter }, hidden) {
  const needle = filter.toLowerCase();
  const leading = [], matches = [];
  for (const entry of directory.entries) {
    if (entry.hidden && !hidden) continue;
    const pos = entry.name.toLowerCase().indexOf(needle);
    if (pos === 0) leading.push(entry);
    else if (pos > 0) matches.push(entry);
  }
  return leading.concat(matches);
}

// For display only. mkdir receives the host path and the validated name separately.
export function destination(parent, name) {
  const separator = parent.startsWith('/') ? '/' : '\\';
  return parent + (parent.endsWith(separator) ? '' : separator) + name;
}
