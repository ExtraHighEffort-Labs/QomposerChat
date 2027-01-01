// Compiled alongside dsh-tool-fs-search's glob.ts. Only an unset or
// explicitly enabled switch selects the coding defaults.
import { isAbsolute, posix, relative, sep } from 'node:path'

/**
 * Common build, cache, and dependency directories skipped by default when
 * `DSH_PRO_GLOB=on` unless explicitly targeted by `path` or `pattern`.
 * Hidden config files and directories (such as `.env`, `.gitignore`, `.github`,
 * `.vscode`) are intentionally omitted so `--hidden` keeps surfacing them.
 */
export const GLOB_COMMON_EXCLUDES: readonly string[] = [
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  'vendor',
  'generated',
  '__generated__',
  '__pycache__',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.parcel-cache',
  '.venv',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
]

const EXCLUDED_SET: ReadonlySet<string> = new Set(GLOB_COMMON_EXCLUDES)

/** Whether the QomposerChat glob behavior is active. */
export function isGlobProEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.DSH_PRO_GLOB === undefined || env.DSH_PRO_GLOB === 'on'
}

/** Enable over-cap top-level sampling under `DSH_PRO_GLOB=on`, preserving configured caps when off. */
export function resolveGlobCaps<T extends { sampleOverCapGlobResults: boolean }>(
  caps: T,
  enabled = isGlobProEnabled(),
): T {
  return enabled && !caps.sampleOverCapGlobResults ? { ...caps, sampleOverCapGlobResults: true } : caps
}

function findMatchingBrace(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length) {
      i += 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length) {
      i += 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}' && depth > 0) depth -= 1
    else if (ch === delimiter && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

function collectPatternTargets(pattern: string, targets: Set<string>, depth = 0): void {
  if (depth > 8 || pattern.startsWith('!')) return
  for (const segment of splitTopLevel(pattern, '/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') continue
    if (EXCLUDED_SET.has(segment)) {
      targets.add(segment)
      continue
    }
    if (segment.startsWith('{') && findMatchingBrace(segment, 0) === segment.length - 1) {
      for (const alt of splitTopLevel(segment.slice(1, -1), ',')) {
        collectPatternTargets(alt, targets, depth + 1)
      }
    }
  }
}

function collectPathTargets(path: string, workdir: string | undefined, targets: Set<string>): void {
  let effective = path
  if (workdir !== undefined && isAbsolute(path)) {
    const rel = relative(workdir, path)
    if (rel.length === 0) return
    if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) effective = rel
  }
  const normalized = posix.normalize(sep === '\\' ? effective.replaceAll('\\', '/') : effective)
  for (const segment of normalized.split('/')) {
    if (EXCLUDED_SET.has(segment)) targets.add(segment)
  }
}

/**
 * Return excluded directory names explicitly targeted by `input.path` or `input.pattern`.
 * When `workdir` is supplied, absolute `path` values inside it are checked relative to
 * `workdir` so a repo living under e.g. `/tmp/build/app` does not disable `build` exclusion.
 */
export function collectExplicitTargets(input: { pattern: string; path?: string }, workdir?: string): Set<string> {
  const targets = new Set<string>()
  if (input.path !== undefined) collectPathTargets(input.path, workdir, targets)
  collectPatternTargets(input.pattern, targets)
  return targets
}

/**
 * Build negated ripgrep `--glob` arguments for common build/dependency directories
 * not explicitly targeted by `input.path` or `input.pattern`.
 *
 * Uses a trailing slash on the bare form (`!**\/<name>/`) so directories are pruned
 * while regular files with the same name (e.g. `src/build`) remain discoverable, plus
 * `!**\/<name>/**` for contents if a search root sits inside an excluded directory.
 */
export function buildGlobExcludes(input: { pattern: string; path?: string }, workdir?: string): string[] {
  const targets = collectExplicitTargets(input, workdir)
  return GLOB_COMMON_EXCLUDES
    .filter(name => !targets.has(name))
    .flatMap(name => [`--glob=!**/${name}/`, `--glob=!**/${name}/**`])
}
