// Only mounted Computer Use rows need the host's keyboard notation. Reuse
// their original store and platform projection, never the inventory itself.
export function observePlatform(ctx, host, readNativePlatforms) {
  let rows = 0;
  let ensure;
  const publish = platform => host.update(state => { state.platform = platform; });

  ctx.inject(['remote:pluginInventory', 'remoteAccess'], scope => {
    scope.remoteAccess.whenAccess('pluginInventory/list', function* () {
      let generation = 0;
      let dirty = true;
      async function load() {
        if (!rows || !dirty) return;
        dirty = false;
        const current = generation;
        // list() takes no signal. A superseded read must never publish or
        // change the retry state of its successor.
        const result = await readNativePlatforms(scope.remote.pluginInventory).catch(() => null);
        if (current !== generation) return;
        if (result?.ok) publish(result.value.at(-1) ?? null);
        else dirty = true;
      }
      function invalidate() {
        generation++;
        dirty = true;
        void load();
      }
      ensure = load;
      yield () => {
        generation++;
        ensure = undefined;
        publish(null);
      };
      yield scope.on('connection/reset', invalidate);
      yield scope.remote.$on('plugin-manager/changed', invalidate);
      yield scope.remote.$on('settings/document-updated', ns => {
        if (ns === 'ui-cua' || ns === 'cua-macos' || ns === 'cua-windows') invalidate();
      });
      void load();
    });
  });

  return {
    getSnapshot: () => host.getSnapshot(),
    subscribe(listener) {
      const stop = host.subscribe(listener);
      rows++;
      void ensure?.();
      return () => { rows--; stop(); };
    },
  };
}
