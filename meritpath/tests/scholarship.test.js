// tests/scholarship.test.js
// Run with: npm test   (or: node tests/scholarship.test.js)
// Plain assert-based checks — no test framework needed for the demo.

const assert = require('assert');
const { calculateScholarship } = require('../lib/scholarship');

let passed = 0;
function check(label, fn) {
  try {
    fn();
    passed++;
    console.log(`✅ ${label}`);
  } catch (err) {
    console.error(`❌ ${label}\n   ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('--- Section 3: Scholarship Tests (8 CGPA categories) ---');

check('CGPA 9.5 -> Platinum Scholar -> 100%', () => {
  const r = calculateScholarship(9.5, 'none');
  assert.strictEqual(r.tier, 'Platinum Scholar');
  assert.strictEqual(r.percent, 100);
});

check('CGPA 9.0 -> Gold Scholar -> 90%', () => {
  const r = calculateScholarship(9.0, 'none');
  assert.strictEqual(r.tier, 'Gold Scholar');
  assert.strictEqual(r.percent, 90);
});

check('CGPA 8.5 -> Silver Scholar -> 75%', () => {
  const r = calculateScholarship(8.5, 'none');
  assert.strictEqual(r.tier, 'Silver Scholar');
  assert.strictEqual(r.percent, 75);
});

check('CGPA 8.0 -> Merit Excellence -> 60%', () => {
  const r = calculateScholarship(8.0, 'none');
  assert.strictEqual(r.tier, 'Merit Excellence');
  assert.strictEqual(r.percent, 60);
});

check('CGPA 7.5 -> Merit Honor -> 45%', () => {
  const r = calculateScholarship(7.5, 'none');
  assert.strictEqual(r.tier, 'Merit Honor');
  assert.strictEqual(r.percent, 45);
});

check('CGPA 7.0 -> Merit Award -> 30%', () => {
  const r = calculateScholarship(7.0, 'none');
  assert.strictEqual(r.tier, 'Merit Award');
  assert.strictEqual(r.percent, 30);
});

check('CGPA 6.0 -> Merit Support -> 15%', () => {
  const r = calculateScholarship(6.0, 'none');
  assert.strictEqual(r.tier, 'Merit Support');
  assert.strictEqual(r.percent, 15);
});

check('CGPA below 6.0 -> Not Eligible -> 0%', () => {
  const r = calculateScholarship(5.99, 'none');
  assert.strictEqual(r.tier, 'Not Eligible');
  assert.strictEqual(r.percent, 0);
});

console.log('\n--- Extracurricular bonus tests ---');

check('National level -> +5 bonus', () => {
  const r = calculateScholarship(8.0, 'national');
  assert.strictEqual(r.bonus, 5);
  assert.strictEqual(r.percent, 65); // 60 + 5
});

check('State level -> +3 bonus', () => {
  const r = calculateScholarship(8.0, 'state');
  assert.strictEqual(r.bonus, 3);
  assert.strictEqual(r.percent, 63);
});

check('District level -> +1 bonus', () => {
  const r = calculateScholarship(8.0, 'district');
  assert.strictEqual(r.bonus, 1);
  assert.strictEqual(r.percent, 61);
});

check('No activity -> +0 bonus', () => {
  const r = calculateScholarship(8.0, 'none');
  assert.strictEqual(r.bonus, 0);
  assert.strictEqual(r.percent, 60);
});

check('Bonus is capped at 100% total (edge case)', () => {
  const r = calculateScholarship(9.5, 'national'); // 100 + 5 -> should cap at 100
  assert.strictEqual(r.percent, 100);
});

console.log('\n--- Basic path / boundary tests ---');

check('Rejects CGPA above 10', () => {
  assert.throws(() => calculateScholarship(10.5, 'none'));
});

check('Rejects negative CGPA', () => {
  assert.throws(() => calculateScholarship(-1, 'none'));
});

check('Rejects non-numeric CGPA', () => {
  assert.throws(() => calculateScholarship('abc', 'none'));
});

console.log(`\n${passed} check(s) passed.`);
