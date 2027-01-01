// The shell and Settings can be compiled into different plugin bundles.
// Keep one pending, single-use browser prompt for this window only.
const key = Symbol.for('orbit.installPrompt');

function observe(host) {
  const mode = host.matchMedia?.('(display-mode: standalone)');
  const listeners = new Set();
  let pending, state = 'manual';
  function update(next) {
    state = next;
    for (const notify of listeners) notify();
  }
  function displayChanged() {
    if (mode?.matches || host.navigator.standalone) {
      pending = undefined;
      update('standalone');
    } else if (state === 'standalone') update('manual');
  }
  function available(event) {
    if (state === 'standalone' || state === 'prompting' || typeof event.prompt !== 'function') return;
    event.preventDefault();
    pending = event;
    update('ready');
  }
  function installed() {
    pending = undefined;
    if (state !== 'standalone') update('installed');
  }
  async function install() {
    if (!pending) return;
    const event = pending;
    pending = undefined;
    update('prompting');
    try {
      // Invoke synchronously from the button. Older implementations return
      // nothing from prompt() and supply the decision via userChoice.
      const choice = await event.prompt() ?? await event.userChoice;
      if (state === 'prompting') update(choice?.outcome === 'accepted' ? 'accepted' : 'manual');
    } catch {
      if (state === 'prompting') update('error');
    }
  }
  displayChanged();
  host.addEventListener('beforeinstallprompt', available);
  host.addEventListener('appinstalled', installed);
  mode?.addEventListener?.('change', displayChanged);
  return {
    owners: 0,
    install,
    snapshot: () => state,
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    dispose() {
      host.removeEventListener('beforeinstallprompt', available);
      host.removeEventListener('appinstalled', installed);
      mode?.removeEventListener?.('change', displayChanged);
      pending = undefined;
      listeners.clear();
    },
  };
}

export function mountInstallPrompt() {
  // Shared viewer documents deliberately omit the manifest.
  if (window.dshDesktopBoot || window.top !== window || !document.querySelector('link[rel="manifest"]'))
    return () => {};
  const store = window[key] ??= observe(window);
  store.owners++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--store.owners === 0) {
      store.dispose();
      delete window[key];
    }
  };
}

function instructions() {
  if (window.isSecureContext === false) return 'Open QomposerChat on localhost or over HTTPS to install it.';
  const { userAgent, maxTouchPoints } = window.navigator;
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1))
    return 'In Safari, tap Share, then Add to Home Screen. Turn on Open as Web App if shown.';
  if (/Android/.test(userAgent))
    return 'In Chrome, open the menu and choose Add to Home screen, then Install if available.';
  if (/Macintosh/.test(userAgent) && /Safari/.test(userAgent) && !/Chrome/.test(userAgent))
    return 'In Safari, choose File → Add to Dock if available.';
  return 'Look for Install in the address bar or browser menu. If it’s missing, try Chrome or Edge.';
}

function InstallCard({ store }) {
  const state = React.useSyncExternalStore(store.subscribe, store.snapshot);
  const status = {
    standalone: 'QomposerChat is running in its own window.',
    installed: 'QomposerChat is installed. Open it from your apps.',
    ready: 'Open QomposerChat in its own window from your apps.',
    prompting: 'Finish installing in your browser.',
    accepted: 'Installation accepted. Check your device’s apps for QomposerChat.',
  }[state];
  return <div className="oc-install">
    <div>
      <p role="status">{status ?? ((state === 'error' ? 'The install prompt couldn’t open. ' : '') + instructions())}</p>
      <p>Keep the QomposerChat server running at the same address and port.</p>
    </div>
    {(state === 'ready' || state === 'prompting') &&
      <button type="button" disabled={state === 'prompting'} onClick={store.install}>Install QomposerChat</button>}
  </div>;
}

export function InstallApp() {
  const store = window[key];
  return store ? <InstallCard store={store}/> : null;
}
