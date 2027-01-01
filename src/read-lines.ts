// This module is bundled once in dsh-util-values. Never register an input
// array, even a frozen one. It might have holes, getters, proxies or extra keys.
type ReadLine = { number: number; text: string }
const complete = new WeakSet<object>()

export function isReadLines(value: unknown): boolean {
  return typeof value === 'object' && value !== null && complete.has(value)
}

/** Build the native reader's own dense, immutable JSON leaf. Only primitives
 * enter a shared row. Unexpected data goes through ordinary validation intact. */
export function createReadLines() {
  const lines: ReadLine[] = []
  let valid = true
  return {
    get length() { return lines.length },
    append(number: number, text: string) {
      valid &&= Number.isSafeInteger(number) && number > 0 && typeof text === 'string'
      const line = { number, text }
      // Define an own index even in the presence of an inherited setter.
      Object.defineProperty(lines, lines.length, {
        value: valid ? Object.freeze(line) : line,
        enumerable: true, writable: true, configurable: true,
      })
    },
    finish() {
      if (valid) {
        Object.freeze(lines)
        complete.add(lines)
      }
      return lines
    },
  }
}
