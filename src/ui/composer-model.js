// The composer has room for a model's family and tier, not its vendor or
// snapshot date. The picker, tooltip and accessible name keep the full name.
const month = '(?:0[1-9]|1[0-2])', day = '(?:0[1-9]|[12]\\d|3[01])';
const year = '20\\d{2}';
const fullDate = new RegExp('[\\s-]+\\(?(?:' + year + month + day + '|' + year + '-' + month + '-' + day + ')\\)?$');
const shortDate = new RegExp('[\\s-]+\\(?' + month + day + '\\)?$');

export function compactModel(name) {
  if (typeof name !== 'string') return name;
  const full = name.trim();
  const native = /^DeepSeek[\s-]+(?=[VR]\d)/i.exec(full);
  // Four digits can be part of another provider's model name. Only our own
  // naming scheme is known to use MMDD snapshots.
  if (!native) return full.replace(fullDate, '') || full;
  const short = full.slice(native[0].length).replace(fullDate, '').replace(shortDate, '');
  return short.split(/[\s-]+/).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
}
