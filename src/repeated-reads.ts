import type { WireBlock, WireMessage } from './wire-types.ts'

// Only edit the new wire representation, after QomposerChat has validated all call IDs.
// The preceding full result must still be present in this exact request. This
// makes compaction, forks and replays independent of any process-local cache.
// The serializer selects acrossHistory by default. Off keeps the original rule.
export function compactRepeatedReads(messages: WireMessage[], acrossHistory = false) {
  if (acrossHistory) return compactReadsAcrossHistory(messages)
  let previous: string | undefined
  for (let i = 1; i < messages.length; i++) {
    const message = messages[i]
    if (message.role === 'assistant') continue
    const assistant = messages[i - 1]
    const result = message.content[0]
    const calls = assistant.content.filter(block => block.type === 'tool_use')
    const call = calls[0]
    const prior = previous
    previous = undefined
    if (assistant.role !== 'assistant' || calls.length !== 1 || call.name !== 'read'
      || typeof call.input.file_path !== 'string' || Object.keys(call.input).length !== 1
      || message.role !== 'user' || message.content.length !== 1 || result.type !== 'tool_result'
      || result.tool_use_id !== call.id || result.is_error !== false || result.content.length !== 1) continue

    const block = result.content[0]
    if (block.type !== 'text' || block.text.length < 1024 || !block.text.startsWith('<path>')
      || !block.text.includes('</path>\n<type>file</type>\n<content>\n1: ')
      || !/\n\(End of file - total \d+ lines\)\n<\/content>$/.test(block.text)) continue

    // Compare the complete rendering (including resolved path and line numbers).
    // A third consecutive read prints the file again, as does any requested range.
    if (block.text !== prior) {
      previous = block.text
      continue
    }
    result.content = [{ type: 'text', text: 'Same path and text as the preceding read. Use offset and limit to repeat a range.' }]
  }
}

const OPEN = '<path>'
const BODY = '</path>\n<type>file</type>\n<content>\n'
const CLOSE = '\n</content>'
const MIN_READ_LENGTH = 1024
const END = /^\(End of file - total (\d+) lines\)$/
const PARTIAL = /^\(Showing lines (\d+)-(\d+) of (\d+)\. Use offset=\d+ to continue\.\)$/
const CAPPED = /^\(Output capped\. Showing lines (\d+)-(\d+)\. Use offset=\d+ to continue\.\)$/

interface ReadWindow { path: string; first: number; lines: string[]; footer: string; total?: number }
interface Repeat { path: string; first: number; notice: string; text: string }
interface FileView { total?: number; lines: Map<number, string>; initial?: Repeat; more?: Map<string, Repeat> }

// The pre-scan also sees results from unrelated tools. A malformed text value
// must never reach the string operations, even when another file can repeat.
function resultText(result: Extract<WireBlock, { type: 'tool_result' }>) {
  if (result.is_error !== false || result.content?.length !== 1) return
  const block = result.content[0]
  if (block?.type === 'text' && typeof block.text === 'string') return block.text
}

// Match the entire first line, even when the path contains a literal </path>.
// String checks avoid capturing the whole read in the last RegExp match.
function renderedPath(text: string) {
  if (!text.startsWith(OPEN) || !text.endsWith(CLOSE)) return
  const end = text.indexOf('\n') - '</path>'.length
  if (end >= OPEN.length && text.startsWith(BODY, end)) return text.slice(OPEN.length, end)
}

// Only identical renderings can shorten. This request-local scan rules out
// unique windows without splitting them. Call and row validation stay in order.
function repeatablePaths(messages: WireMessage[]) {
  const first = new Map<string, string>()
  const otherWindows = new Set<string>()
  const paths = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'user') continue
    for (const result of message.content) {
      if (result.type !== 'tool_result') continue
      const text = resultText(result)
      if (text === undefined || text.length < MIN_READ_LENGTH) continue
      const path = renderedPath(text)
      if (path === undefined || paths.has(path)) continue
      // Hash the path alone for one-off files. Further windows include their
      // resolved path in the rendering, so they can share one set.
      const prior = first.get(path)
      if (prior === undefined) first.set(path, text)
      else if (prior === text) paths.add(path)
      else {
        // Large equal-length strings can collide in a Set. A bounded key only
        // selects files for validation. Shortening still requires exact text.
        const key = text.length <= 8 * 1024 ? text : text.slice(0, 1024) + text.slice(-1024)
        if (otherWindows.has(key)) paths.add(path)
        else otherWindows.add(key)
      }
    }
  }
  return paths
}

// Accept only the native envelope with consecutive line numbers that agree with
// its footer. Pruned, rewritten and foreign results never qualify.
function parseRead(text: string, files: Map<string, FileView>, paths: Set<string>, previousPath: string):
  ReadWindow | Repeat | undefined {
  const path = renderedPath(text)
  if (path === undefined) return
  // An exact match in the current view already passed all line and footer
  // checks. Replacing or deleting that view also drops its validated windows.
  // Compare the first window directly so freshly rendered copies need no hash.
  const view = files.get(path)
  const repeat = view?.initial?.text === text ? view.initial : view?.more?.get(text)
  if (repeat) return repeat
  // A different file can still rebind a tracked alias on success or invalidate
  // its old view on failure. Otherwise an unrelated path has no effect.
  if (!paths.has(path) && !paths.has(previousPath)) return
  const lines = text.slice(OPEN.length + path.length + BODY.length, -CLOSE.length).split('\n')
  const footer = lines.pop() as string
  const end = END.exec(footer), partial = PARTIAL.exec(footer), capped = CAPPED.exec(footer)
  if (lines.length === 0) return end?.[1] === '0' ? { path, first: 1, lines, footer, total: 0 } : undefined
  if (lines.pop() !== '' || lines.length === 0) return
  const first = parseInt(lines[0], 10)
  const last = first + lines.length - 1
  const range = partial ?? capped
  if (!lines.every((line, i) => line.startsWith(first + i + ': '))
    || !(end ? Number(end[1]) === last : range && Number(range[1]) === first && Number(range[2]) === last)) return
  return { path, first, lines, footer, total: end ? last : partial ? Number(partial[3]) : undefined }
}

// Each decision uses only this result and earlier ones, so appending to the
// history never changes a prefix that was already sent. Trailing user text can
// merge into a result message later, so it must not affect the outcome.
function compactReadsAcrossHistory(messages: WireMessage[]) {
  const paths = repeatablePaths(messages)
  if (!paths.size) return
  const files = new Map<string, FileView>()
  const resolved = new Map<string, string>()
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>()
  let single: Extract<WireBlock, { type: 'tool_use' }> | undefined
  let shortened: Set<string> | undefined
  for (const message of messages) {
    if (message.role === 'assistant') {
      // A single call needs no ID table. A mismatched result must still be ignored.
      const only = message.content.length === 1 ? message.content[0] : undefined
      single = only?.type === 'tool_use' ? only : undefined
      if (single) continue
      calls.clear()
      for (const block of message.content) {
        if (block.type === 'tool_use') calls.set(block.id, block)
      }
      continue
    }
    if (message.role !== 'user') continue
    if (!message.content.some(block => block.type === 'tool_result')) continue
    const retry = shortened
    shortened = undefined
    for (const result of message.content) {
      if (result.type !== 'tool_result') continue
      if (single && single.id !== result.tool_use_id) continue
      const call = single ?? calls.get(result.tool_use_id)
      if (call?.name !== 'read' || typeof call.input.file_path !== 'string') continue
      const previousPath = resolved.get(call.input.file_path) ?? call.input.file_path
      const text = resultText(result)
      const read = text !== undefined
        && Object.keys(call.input).every(key => ['file_path', 'offset', 'limit'].includes(key))
        ? parseRead(text, files, paths, previousPath) : undefined
      if (!read || text === undefined || read.first !== (call.input.offset ?? 1)) {
        // A failed or unrecognized read leaves no reliable view of this file.
        files.delete(previousPath)
        continue
      }
      const { path, first } = read
      resolved.set(call.input.file_path, path)
      if ('notice' in read) {
        // Asking again right after a short result restores the text.
        if (retry?.delete(read.text)) continue
        shortened ??= new Set()
        shortened.add(read.text)
        result.content = [{ type: 'text', text: read.notice }]
        continue
      }
      if (!paths.has(path)) continue
      const { lines, footer, total } = read
      let view = files.get(path)
      // Any visible difference, including the line count, retires every earlier
      // result for the file. A later revert prints in full once more.
      if (!view || (total !== undefined && view.total !== undefined && total !== view.total)
        || lines.some((line, i) => (view?.lines.get(first + i) ?? line) !== line)) {
        view = { lines: new Map() }
        files.set(path, view)
      }
      view.total ??= total
      for (let i = 0; i < lines.length; i++) view.lines.set(first + i, lines[i])

      if (text.length < MIN_READ_LENGTH) continue
      // Beyond safe integer precision, distinct rows can share a map key.
      // A window that conflicts with itself would invalidate the view on replay.
      if ((!Number.isSafeInteger(first) || !Number.isSafeInteger(first + lines.length))
        && lines.some((line, i) => view.lines.get(first + i) !== line)) continue
      const notice = `Unchanged read of ${path}\nSame numbered lines as the earlier full result above, starting at line ${first}.\n`
        + `${footer}\nIf you need the text repeated, issue this read again.`
      if (notice.length < text.length) {
        const repeat = { path, first, notice, text }
        if (!view.initial) view.initial = repeat
        else (view.more ??= new Map()).set(text, repeat)
      }
    }
  }
}
