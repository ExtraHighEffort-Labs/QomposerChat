// Used for both the owner's preview and host admission. Consent belongs to the request.
import { isTeamFile, teamChecks } from './team-plan.js';

const planKeys = ['id', 'sourceId', 'title', 'brief', 'files', 'check', 'review',
  'requestLimit', 'minutes', 'concurrency', 'variants'];
const variantKeys = ['id', 'name', 'focus', 'mode'];
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const fold = value => value.toLowerCase().toUpperCase().normalize();

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

// As in team-plan, copy only own, enumerable data fields. Getters, sparse
// arrays and fields JSON would drop must never change what was previewed.
function field(input, key) {
  const entry = Object.getOwnPropertyDescriptor(input, key);
  if (!entry?.enumerable || !Object.hasOwn(entry, 'value')) throw new TypeError();
  return entry.value;
}

function record(input, keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).length !== keys.length) throw new TypeError();
  return Object.fromEntries(keys.map(key => [key, field(input, key)]));
}

function list(input, max) {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) throw new TypeError();
  const length = Object.getOwnPropertyDescriptor(input, 'length').value;
  if (!integer(length, 0, max) || Reflect.ownKeys(input).length !== length + 1) throw new TypeError();
  return Array.from({ length }, (_, i) => field(input, i));
}

function copyPlan(input) {
  try {
    const plan = record(input, planKeys);
    plan.files = list(plan.files, 16);
    plan.variants = list(plan.variants, 4).map(item => record(item, variantKeys));
    return plan;
  } catch {
    fail('invalid_plan', 'Check the comparison fields, file list and alternatives.');
  }
}

function text(value, max, multiline = false) {
  return typeof value === 'string' && value.length <= max && value.isWellFormed() &&
    /[^\s\p{Cf}]/u.test(value) && !/\p{Bidi_Control}/u.test(value) &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(multiline ? value.replace(/[\r\n\t]/g, '') : value);
}

function validateFiles(files) {
  if (!files.length || !files.every(isTeamFile))
    fail('invalid_files', 'Assign 1 to 16 safe relative file paths.');
  // Match team ownership at every component, even for different leaves.
  const root = new Map();
  for (const file of files) {
    let directory = root;
    const parts = file.split('/');
    for (const [i, part] of parts.entries()) {
      const key = fold(part), leaf = i === parts.length - 1;
      const prior = directory.get(key);
      if (prior && (prior.part !== part || prior.leaf !== leaf))
        fail('ambiguous_path', 'Use consistent path spelling and keep file names separate from directories.');
      if (prior && leaf) fail('duplicate_file', 'List each file only once.');
      if (!prior) directory.set(key, { part, leaf, children: new Map() });
      directory = directory.get(key).children;
    }
  }
}

function validateVariants(variants) {
  if (variants.length < 2) fail('invalid_variants', 'Include 2 to 4 alternatives.');
  const names = new Set();
  for (const [i, variant] of variants.entries()) {
    if (variant.id !== 'abcd'[i])
      fail('invalid_variant_id', 'Use consecutive alternative IDs starting with a.');
    if (!['flash', 'architect'].includes(variant.mode))
      fail('invalid_mode', 'Choose Flash or Architect for each alternative.');
    if (!text(variant.name, 40))
      fail('invalid_name', 'Give each alternative a name of 1 to 40 characters.');
    if (!text(variant.focus, 300))
      fail('invalid_focus', 'Describe each focus in one line of 1 to 300 characters.');
    variant.name = variant.name.trim();
    variant.focus = variant.focus.trim();
    // Compare display names independently of case, spacing and invisible characters.
    const key = fold(variant.name.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
      .trim().replace(/\s+/gu, ' '));
    if (!key || names.has(key)) fail('duplicate_name', 'Give each alternative a distinct visible name.');
    names.add(key);
  }
}

// Drafts need only modes and the review switch to preview the minimum.
export function minimumRequests({ variants, review }) {
  let requests = review ? 1 : 0; // Reserve the final judge once.
  for (const { mode } of variants) {
    requests += 4; // Editor and tester.
    if (mode === 'architect') requests += 2;
    if (review) requests += 2;
  }
  return requests;
}

export function validateComparison(input, maxConcurrency = 4) {
  const plan = copyPlan(input);
  const { id, sourceId, title, brief, files, check, review, requestLimit, minutes, concurrency, variants } = plan;
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) fail('invalid_id', 'Use a valid comparison ID.');
  if (!text(sourceId, 256) || sourceId !== sourceId.trim()) fail('invalid_source', 'Choose a source session.');
  if (!text(title, 100)) fail('invalid_title', 'Give the comparison a title of 1 to 100 characters.');
  if (!text(brief, 2000, true)) fail('invalid_brief', 'Write a shared brief of 1 to 2,000 characters.');
  plan.title = title.trim();
  plan.brief = brief.trim();
  validateFiles(files);
  if (!teamChecks.includes(check)) fail('invalid_check', 'Choose a built-in check for all alternatives.');
  if (typeof review !== 'boolean') fail('invalid_review', 'Choose whether to include independent reviews.');
  validateVariants(variants);
  const minimum = minimumRequests(plan);
  if (!integer(requestLimit, minimum, 100))
    fail('invalid_request_limit', 'Allow ' + minimum + ' to 100 requests for this comparison.');
  if (!integer(minutes, 1, 60)) fail('invalid_minutes', 'Choose a whole number of minutes from 1 to 60.');
  if (!Number.isSafeInteger(maxConcurrency) || !integer(concurrency, 1, Math.min(maxConcurrency, variants.length)))
    fail('invalid_concurrency', 'Choose a positive concurrency within the host limit and number of alternatives.');
  return plan;
}
