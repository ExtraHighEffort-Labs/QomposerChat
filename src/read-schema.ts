import { types } from 'node:util'

// createReadLines checks exactly these fields as it constructs the frozen
// rows. Recheck the live schema on every use, including after plugin changes.
const lines = {
  type: 'array',
  items: {
    type: 'object', additionalProperties: false,
    properties: { number: { type: 'integer' }, text: { type: 'string' } },
    required: ['number', 'text'],
  },
}

// Walk only the fixed template. Never call a getter or a proxy trap while
// deciding whether to fall back to the native schema interpreter.
function matches(node: unknown, template: unknown): boolean {
  if (typeof template !== 'object' || template === null) return node === template
  if (typeof node !== 'object' || node === null || types.isProxy(node) ||
      Array.isArray(node) !== Array.isArray(template) ||
      Object.getPrototypeOf(node) !== Object.getPrototypeOf(template)) return false
  const keys = Reflect.ownKeys(template)
  if (Reflect.ownKeys(node).length !== keys.length) return false
  for (const key of keys) {
    const prop = Object.getOwnPropertyDescriptor(node, key)
    if (!prop || !Object.hasOwn(prop, 'value') ||
        prop.enumerable !== Object.prototype.propertyIsEnumerable.call(template, key) ||
        !matches(prop.value, Reflect.get(template, key))) return false
  }
  return true
}

export function isReadLinesSchema(node: unknown): boolean {
  return matches(node, lines)
}
