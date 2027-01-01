// The product version comes from the package. The pinned engine version and
// the content-addressed build have different lifetimes. Never select a build
// by its display version.
export function isAppVersion(value) {
  if (typeof value !== 'string' || value.length > 64) return false;
  const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([a-zA-Z0-9.-]+))?(?:\+([a-zA-Z0-9.-]+))?$/.exec(value);
  if (!match) return false;
  const [, pre, metadata] = match;
  return !pre?.split('.').some(id => !id || /^0\d+$/.test(id)) &&
    !metadata?.split('.').some(id => !id);
}

export function releaseLabel(build, appVersion) {
  return appVersion ? `v${appVersion} (build ${build})` : `build ${build}`;
}
