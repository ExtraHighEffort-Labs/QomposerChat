// After an offline build, run with DSH_PRO_OFFLINE=1 and node bench/compare.js.
// No owner decision is made. Only aggregate measurements leave the fixture.
import { withComparisonWeb } from './compare-web.js';

const summary = await withComparisonWeb(async web => (await web.play()).summary);
console.log(JSON.stringify(summary, null, 2));
