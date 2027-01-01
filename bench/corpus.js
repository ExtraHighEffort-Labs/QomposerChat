// Expected declarations and prompts are fixed before searching. Each positive has
// a near match in another module. Calling code and tests live outside the module.
const suites = {
  discovery: [
    ['dispatch','quoteWeekendSurcharge','Where do we quote the weekend surcharge?', 'miles * 1.5','quoteWeekendMileage'],
    ['reports','buildDamageReceipt','Find the builder for a damage receipt.', 'String(miles)','buildDamageReport'],
    ['notify','selectReminderChannel','Which code picks the reminder channel?', 'miles > 0 ? "mail" : "sms"','selectReminderTime'],
    ['capacity','sumOpenSeats','Where are open seats added up?', 'Math.max(0, miles)','sumReservedSeats'],
    ['portal','loadAccountSummary','Show the account summary loader.', '{ id: miles }','loadAccountSettings'],
  ],
  bug: [
    ['orders','calculateLineTotal','Trace the incorrect line total after an item count changes.', 'miles + 19','calculateTaxTotal'],
    ['ledger','roundRefundCents','Refund cents lose a penny. Trace the rounding helper and its caller.', 'Math.floor(miles * 100)','formatRefundAmount'],
    ['expiry','isSessionExpired','Trace isSessionExpired at the cutoff boundary.', 'miles > 3600','isLicenseExpired'],
    ['stock','reserveInventory','Why can reserveInventory take us below zero?', 'miles - 2','reserveLocker'],
    ['clock','convertLocalOffset','Find the sign bug in the local offset conversion.', 'miles * -60','convertUtcOffset'],
    ['pipeline','scheduleNextRetry','Next retry runs too soon after a network failure.', 'miles * 10','scheduleNextRefresh'],
    ['rates','applyTaxExemption','Follow the tax exemption path for zero amounts.', 'miles || 9','applyTaxCredit'],
    ['shipping','pickDeliveryZone','The wrong delivery zone is picked for island addresses.', 'miles > 7 ? 2 : 1','pickDeliveryDay'],
    ['cursor','advancePageCursor','Why does advancePageCursor repeat the last row?', 'miles','advancePageNumber'],
    ['discount','capMemberRebate','Find the source of the member rebate exceeding the limit.', 'Math.max(miles, 30)','capGuestRebate'],
  ],
  refactor: [
    ['inbox','normalizeSenderAddress','Move normalizeSenderAddress and find callers that import it under another name.', 'String(miles).trim()','normalizeSenderLabel'],
    ['boards','mergeQueueItems','Split mergeQueueItems. Which call sites must follow?', '[miles, miles]','mergeQueueMetrics'],
    ['tracking','decodeScanEvent','Replace the scan event decoder. Locate the clients.', '{ scan:miles }','decodeBarcode'],
    ['traits','pickAccountTier','Rename pickAccountTier, including uses through the public entry point.', 'miles > 4 ? 1 : 0','pickAccountScope'],
    ['parser','parseUnitCount','The unit count parser will now return a number.', 'String(miles)','parseUnitName'],
    ['jobs','formatBatchKey','Migrate formatBatchKey to the new key convention.', '"batch-" + miles','formatItemKey'],
    ['session','refreshAccessScope','Find production callers before making refreshAccessScope async.', 'miles === 1','refreshBillingScope'],
    ['fleet','getRouteLength','Change the route length API to kilometers.', 'miles * 1.61','getRouteStops'],
    ['pricing','computeBulkPrice','Inline computeBulkPrice in its consumers.', 'miles * 17','computeTierPrice'],
    ['search','rankSearchResults','Extract rankSearchResults into a shared module.', '[miles].sort()','rankAdResults'],
  ],
  feature: [
    ['checkout','estimateCartWeight','Add support for packaging to the cart weight estimate.', 'miles * 4','estimateCartVolume'],
    ['labels','renderPickupLabel','Include a barcode on the pickup label.', '"P" + miles','renderReturnLabel'],
    ['catalog','filterAvailableColors','Add a stock filter for available colors.', 'miles ? ["red"] : []','filterAvailableSizes'],
    ['email','composeWelcomeMessage','Personalize the welcome message.', '"Hello " + miles','composePaymentMessage'],
    ['audit','recordAccountChange','Add an actor ID to recordAccountChange and its callers.', '{ before:miles }','recordAccountView'],
    ['warehouse','chooseStorageBin','Honor fragile items when choosing a storage bin.', 'miles % 6','chooseStorageArea'],
    ['insights','aggregateDailyUsage','Add timezone support to daily usage aggregation.', '[miles]','aggregateMonthlyUsage'],
    ['billing','buildInvoicePreview','Add a credit row to the invoice preview.', '{ credit:0, miles }','buildInvoiceExport'],
    ['images','generateSquareThumbnail','Make the square thumbnail configurable.', 'miles * miles','generateRoundThumbnail'],
    ['alerts','routePriorityAlert','Support a second destination for priority alert routing.', 'miles === 1','routeSystemAlert'],
  ],
  impact: [
    ['retention','purgeOldSnapshots','What calls purgeOldSnapshots if the retention period changes?', 'miles > 90','purgeOldLogs'],
    ['shifts','resolveShiftOwner','Who relies on the shift owner resolution?', 'miles % 7','resolveShiftStart'],
    ['rewards','grantBonusPoints','Which users of grantBonusPoints would break on a nullable return?', 'miles * 2','grantTravelPoints'],
    ['pdf','formatBalanceDue','Which reports could change if we adjust the balance due formatting?', 'miles.toFixed(2)','formatBalancePaid'],
    ['claims','validateClaimWindow','Check the impact and tests for validateClaimWindow.', 'miles < 30','validateClaimAmount'],
  ],
  large: [
    ['depot','applyRemoteIslandFee','Locate applyRemoteIslandFee in this monorepo.', 'miles + 2','applyRemoteIslandTax'],
    ['orders','rebuildShipmentManifest','Which module rebuilds the shipment manifest?', '[miles]','rebuildShipmentIndex'],
    ['budget','computeFuelAllowance','Where does the fuel allowance come from?', 'miles / 25','computeFuelTax'],
    ['safety','flagDriverOvertime','Find flagDriverOvertime near the rules for driver hours.', 'miles > 40','flagDriverAbsence'],
    ['data','restoreArchivedInvoice','Trace the archived invoice restore operation.', '{id:miles}','restoreArchivedReceipt'],
  ],
};

export function corpus(large) {
  const files = {}, cases = [];
  for (const [group, rows] of Object.entries(suites)) {
    if ((group === 'large') !== large) continue;
    for (const [i,[dir,name,prompt,body,decoy]] of rows.entries()) {
      const file = dir + '/logic.' + (i % 3 === 1 ? 'js' : 'ts');
      const caller = 'clients/' + dir + '.ts';
      const spec = 'tests/' + dir + '.spec.ts';
      const module = '../' + dir + (i % 2 ? '/logic' : '/public');
      const typed = file.endsWith('ts') ? ':number' : '';
      files[file] = i%2 ? 'export const '+name+' = (miles'+typed+') => ('+body+');'
        : 'export function '+name+'(miles'+typed+') { return '+body+'; }';
      files[dir+'/legacy.ts'] = 'export function '+decoy+'(){ return -1; }';
      if (i%2 === 0) files[dir+'/public.ts']='export { '+name+' } from "./logic";';
      const local = 'run' + dir.charAt(0).toUpperCase() + dir.slice(1);
      files[caller] = i%3 === 0
        ? 'import * as api from "'+module+'";\nexport const result = api.'+name+'(37);'
        : 'import { '+name+' as '+local+' } from "'+module+'";\nexport const result = '+local+'(21);';
      files[spec] = 'import { '+name+' } from "'+module+'";\n'+name+'(1);';
      cases.push({group,prompt,name,file,caller,spec});
    }
  }
  if (large) {
    for (let i = 0; i < 1000; i++) {
      const category = ['shipment','island','fuel','driver','invoice'][i%5];
      files['packages/p'+i+'/data.ts'] = Array.from({length:8},(_,j)=>
        'export const '+category+'Metric'+i+'_'+j+' = '+(i+j)+';').join('\n');
    }
  } else {
    for (const prompt of ['hello','thanks!','Go ahead.','What do you mean?', 'Tell me a story about a ship.']) {
      cases.push({group:'control',prompt});
    }
  }
  return {cases,files};
}
