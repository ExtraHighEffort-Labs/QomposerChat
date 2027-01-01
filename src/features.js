// Shared by the standalone CLI, isolated loopback driver and native plugin.
export const switches = Object.freeze({
  DSH_PRO_TOOLS: 'on',
  DSH_PRO_READS: 'on',
  DSH_PRO_GLOB: 'on',
  DSH_PRO_EDIT_CHECK: 'on',
  DSH_PRO_TS_PATHS: 'on',
  DSH_PRO_POLICY_CACHE: 'on',
  DSH_PRO_RECOVERY: 'on',
  DSH_PRO_FOLD: 'on',
  DSH_PRO_LOOPS: 'on',
});
// Only the launcher can opt in to these features. Escalation additionally
// requires adaptive reasoning and a qualifying turn.
export const optIns = Object.freeze([
  'DSH_PRO_VERIFY','DSH_PRO_CHECKPOINTS','DSH_PRO_MEMORY','DSH_PRO_CONTINUITY','DSH_PRO_AGENTS','DSH_PRO_REMOTE',
  'DSH_PRO_ADAPTIVE','DSH_PRO_ESCALATE','DSH_PRO_PERFORMANCE',
  'DSH_PRO_REVIEW','DSH_PRO_REVIEW_FIX','DSH_PRO_TEST_SETUP','DSH_PRO_TEAMS','DSH_PRO_COMPARE',
  'DSH_PRO_PROFILES','DSH_PRO_ROLE_EXTENSIONS','DSH_PRO_DEMO',
]);
export const demoEnabled = features => features.DSH_PRO_DEMO==='on' &&
  features.DSH_PRO_REVIEW==='on' && features.DSH_PRO_CHECKPOINTS==='on';
export const allOff = Object.freeze(Object.fromEntries([...Object.keys(switches),...optIns].map(key=>[key,'off'])));

export function configured(env = process.env, strict = false) {
  const result = {};
  for (const key of Object.keys(allOff)) {
    const value = env[key] === undefined ? switches[key] ?? 'off' : env[key];
    if (strict && value !== 'on' && value !== 'off') throw Error('Unknown ' + key);
    if (value === 'on') result[key] = value;
  }
  return result;
}
