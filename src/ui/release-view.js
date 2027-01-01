import { isAppVersion, releaseLabel } from '../release-version.js';

const isBuild = value => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
const notices = {
  invalid_stage: 'The staged update is invalid. Stage a new build on the host.',
  rollback: 'The server rolled back to the previous build.',
  failed: 'The last restart failed. Check the host before trying again.',
};

// Keep only the displayed build and the two fixed choices the host offered.
// A partial status must never turn an unknown busy flag into permission.
export function releaseView(status) {
  if (!status || !isBuild(status.build) ||
      ![status.managed,status.busy,status.updating].every(value => typeof value === 'boolean') ||
      ![status.available,status.rollback].every(value => value === null || isBuild(value)) ||
      ![status.appVersion,status.availableVersion,status.rollbackVersion].every(value => value === undefined || isAppVersion(value)) ||
      !(status.reason === null || typeof status.reason === 'string' && Object.hasOwn(notices,status.reason))) {
    return null;
  }
  const {build,managed,busy,updating,available,rollback,reason} = status;
  const blocked = [
    !managed && 'This server is unmanaged. Update or roll back on the host.',
    updating && 'A restart is in progress. Refresh when the server reconnects.',
    busy && 'The server is busy. Wait for active jobs to finish and close open terminals, then refresh.',
  ].filter(Boolean).join(' ');
  const offers = [];
  if (available && available !== build && reason !== 'invalid_stage') {
    offers.push({action:'update',build,target:available});
  }
  if (rollback && rollback !== build) offers.push({action:'rollback',build,target:rollback});
  // Keep display metadata out of the action payload. Same-version rebuilds
  // are valid choices, so both sides of the confirmation include a build.
  const labels = {current:releaseLabel(build,status.appVersion)};
  for (const {action,target} of offers)
    labels[action] = releaseLabel(target,action==='update' ? status.availableVersion : status.rollbackVersion);
  return {build,blocked,notice:notices[reason] ?? '',offers,labels};
}
