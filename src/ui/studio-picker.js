// Presentation only. Every route keeps the provider and model objects from the
// host catalog, so choosing one submits exactly what the native row would.
const LABS = new Set(['deepseek', 'deepseek-ai', 'z.ai', 'z-ai', 'zai', 'zai-org', 'openai', 'anthropic', 'google',
  'qwen', 'alibaba', 'meta', 'meta-llama', 'mistral', 'mistralai', 'moonshotai', 'moonshot', 'minimax', 'minimaxai', 'xai', 'x-ai']);
const WORDS = { deepseek: 'DeepSeek', glm: 'GLM' };
const BUILD = /^\d{4}(?:\d{2}){0,2}$/;
const STAGE = /^(?:latest|preview|beta|exp|experimental)$/i;

/** Display parts and a conservative identity for one advertised model name. */
export function describeModel(name, badge = '') {
  const full = name.trim();
  const lab = full.match(/^([^:/]+)(?::\s+|\/)(.+)$/);
  const text = lab && LABS.has(lab[1].trim().toLowerCase()) ? lab[2] : full;
  const tokens = text.split(/[\s_-]+/).filter(Boolean);
  // Reformat only slugs whose spelling is known. "claude-opus-5-6" stays as is.
  const slug = !/\s/.test(text) && /^(?:deepseek|glm|kimi)-/i.test(text);
  const words = slug
    ? tokens.map(word => word !== word.toLowerCase() ? word : WORDS[word] ?? word[0].toUpperCase() + word.slice(1))
    : text.split(/\s+/);
  let cut = words.findIndex((word, i) => i > 0 && BUILD.test(word));
  if (cut < 0 && words.length > 1 && STAGE.test(words.at(-1))) cut = words.length - 1;
  const tags = cut < 0 ? [] : [slug ? tokens.slice(cut).join('-') : words.slice(cut).join(' ')];
  if (slug && cut >= 0 && STAGE.test(tokens[cut])) tags[0] = words[cut];
  const identity = tokens.map(word => word.toLowerCase());
  const extra = badge.trim();
  // The account advertises its build as a badge; others put it in the name.
  if (extra && !identity.includes(extra.toLowerCase())) {
    tags.push(extra);
    identity.push(...extra.toLowerCase().split(/[\s_-]+/));
  }
  return { key: identity.join(' '), name: cut < 0 ? words.join(' ') : words.slice(0, cut).join(' '), tags };
}

/**
 * Group equal variants offered by different providers, in catalog order.
 * Returns null for unreadable data so the caller keeps the native list.
 */
export function arrange(groups, resolveText = String) {
  try {
    const families = [];
    const byKey = new Map();
    for (const group of groups) for (const model of group.models) {
      const shown = describeModel(model.name, model.badge ? resolveText(model.badge.text) : '');
      const same = byKey.get(shown.key) ?? [];
      byKey.set(shown.key, same);
      // One provider can list a name twice. Never fold those into one choice.
      let family = same.find(item => item.routes.every(route => route.group.id !== group.id));
      if (!family) {
        family = { ...shown, routes: [], showId: false };
        same.push(family);
        families.push(family);
      }
      family.routes.push({ group, model, provider: group.provider?.name ?? group.name });
    }
    for (const same of byKey.values()) if (same.length > 1) for (const family of same) family.showId = true;
    let index = 0;
    for (const family of families) for (const route of family.routes) {
      route.index = index++;
      const twin = groups.some(group => group.id !== route.group.id && (group.provider?.name ?? group.name) === route.provider);
      route.label = route.provider + (twin ? ' (' + route.group.id + ')' : '') + (family.showId ? ' · ' + route.model.id : '');
    }
    return families;
  } catch {
    return null;
  }
}

/** Keyboard order. It must match the rendered order. */
export const order = families => families.flatMap(family =>
  family.routes.map(({ group, model }) => ({ provider: group.id, model: model.id })));

export function providerCount(groups) {
  const count = groups.filter(group => group.models.length).length;
  return count + (count === 1 ? ' provider' : ' providers');
}
