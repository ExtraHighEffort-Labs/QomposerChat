// Only an origin-relative path supplied by the current host is a mount.
export function remoteRoot(doc = globalThis.document) {
  const root = doc?.querySelector?.('meta[name="orbit-root"]')?.content ??
    doc?.querySelector?.('meta[name="orbit-details"]')?.dataset?.root;
  if (typeof root !== 'string' || !root.startsWith('/') || !root.endsWith('/') ||
      /[?#\\\s]|\/\//.test(root)) return '/';
  try {
    const path = new URL(root,'https://orbit.invalid').pathname;
    return path === root ? root : '/';
  } catch { return '/'; }
}
