// A fixed synthetic workspace and independent answer keys for model trials.
// The repository benchmark never sends these to a provider.
const catalog = Array.from({ length: 80 }, (_, i) =>
  'export function zone' + i + 'Code() { return "zone_' + (i * 23 + 41) + '"; }');
catalog[34] = 'export function resolveParcelWindow() {\n  return "slate_518";\n}';
catalog[68] = 'export function resolveTaxBadge() {\n  return "bronze_92";\n}';
export const files = {
  'regions.ts': catalog.join('\n'),
  'charges.ts': 'export function settleDeliveryFee(units: number, rate: number) {\n  return units * rate;\n}',
  'portal.ts': 'export { settleDeliveryFee } from "./charges";',
  'outbox.ts': 'import { settleDeliveryFee as charge } from "./portal";\nexport const cost = charge(7, 53);',
  'archive.ts': 'export function buildDamagedParcelReceipt() { return "note"; }\nexport function printShippingLabel() {}',
  'orders.ts': 'export function parcelSubtotal(units: number, rate: number) {\n  return units + rate;\n}',
  'labels.ts': 'export function printParcelInvoice() {}\nexport function createDispatchReceipt() {}',
};
export const scenarios = [
  ['definition', 'Which source file defines resolveParcelWindow? Reply only with the basename including the extension.', 'regions.ts'],
  ['alias', 'Which production file calls settleDeliveryFee through an import alias? Exclude declarations and re-exports. Reply only with the basename including extension.', 'outbox.ts'],
  ['value', 'What exact string literal does resolveTaxBadge return in this project? Reply only with its value.', 'bronze_92'],
  ['repair', 'In parcelSubtotal the result should multiply units by the rate. Inspect the current function. Reply only with the corrected return statement using its existing parameter names, with a semicolon. Do not change files.', 'return units * rate;'],
  ['topic', 'Identify the exported function that builds a damaged parcel receipt in this project. Reply only with its exact identifier.', 'buildDamagedParcelReceipt'],
];
export const orders = [
  ['off','tools','hybrid','auto'], ['tools','auto','off','hybrid'],
  ['auto','hybrid','tools','off'], ['hybrid','off','auto','tools'],
];
export function correct(text, expected) {
  const clean = text.trim().replace(/^[\x60'"]|[\x60'"]$/g,'').trim();
  if (expected.startsWith('return ')) return /^return\s+units\s*\*\s*rate\s*;$/.test(clean);
  return clean === expected;
}
