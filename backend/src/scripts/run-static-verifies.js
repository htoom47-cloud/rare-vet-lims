/**
 * Static backend verifies. No database and no production data.
 * Integration scripts that open a database stay out of this list.
 */
const { spawnSync } = require('child_process');
const path = require('path');

const scripts = [
  'verify-inspection-fixes.js',
  'verify-billing-credit-note-safety.js',
  'verify-billing-concurrency.js',
  'verify-store-credit.js',
  'verify-accounting-display.js',
  'verify-ar-balance-sync.js',
  'verify-portal-sync.js',
  'verify-customer-report-notifications.js',
  'verify-portal-mobile-aggregation.js',
  'verify-preliminary-reports.js',
  'verify-rarevet-ai.js',
];

let failed = 0;
for (const script of scripts) {
  const result = spawnSync(process.execPath, [path.join(__dirname, script)], {
    stdio: 'inherit',
    cwd: path.join(__dirname, '../..'),
  });
  if (result.status !== 0) {
    failed += 1;
    console.error(`\nFAILED ${script}\n`);
  }
}

if (failed) {
  console.error(`${failed} static verify script(s) failed`);
  process.exit(1);
}
console.log(`\n${scripts.length} static verify scripts passed\n`);
