// Compiled alongside dsh-tool-fs-search's grep.ts. The match list remains the
// source of truth for counts, search cards, diagnostics and spill files.
import { previewLine, toWorkdirRelative, type GrepMatch } from './search-core.ts'
import type { RetainedItems } from '@deepseek-ai/dsh-output-retention'

export const OMITTED_CONTEXT = '\n(Context omitted. Narrow the search or read a specific range.)'

export function collectContext(workdir: string, maxLineBytes: number) {
  let rows: GrepMatch[] | undefined = []
  let bytes = 0
  return {
    add(row: GrepMatch) {
      if (!rows) return
      const line = previewLine(row.line, maxLineBytes)
      bytes += Buffer.byteLength(line) + 16
      // Keep every match. Drop extra lines as a group if the query was broad.
      if (rows.length >= 80 || bytes > 8192) {
        rows = undefined
        return
      }
      rows.push({ path: toWorkdirRelative(row.path, workdir), lineNumber: row.lineNumber, line })
    },
    rows: () => rows,
  }
}

export function formatWithContext(
  radius: number | undefined, matches: RetainedItems<GrepMatch>, nearby: GrepMatch[] | undefined,
  plain: (matches: RetainedItems<GrepMatch>) => string,
): string {
  if (!radius || !matches.seen) return plain(matches)
  if (!nearby || matches.truncated) return plain(matches) + OMITTED_CONTEXT
  if (!nearby.length) return plain(matches)

  const groups = new Map<string, Map<number, string>>()
  for (const row of matches.items) {
    if (!groups.has(row.path)) groups.set(row.path, new Map())
    groups.get(row.path)!.set(row.lineNumber, '>' + row.lineNumber + ': ' + row.line)
  }
  for (const row of nearby) {
    const file = groups.get(row.path)
    if (file && !file.has(row.lineNumber)) file.set(row.lineNumber, ' ' + row.lineNumber + ': ' + row.line)
  }
  const sections = [`Found ${matches.seen} ${matches.seen === 1 ? 'match' : 'matches'} (> marks matches)`]
  for (const [path, rows] of groups) {
    const lines = [...rows].sort(([a], [b]) => a - b).map(([, text]) => text)
    sections.push([path, ...lines].join('\n'))
  }
  return sections.join('\n\n')
}
