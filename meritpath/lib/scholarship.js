// lib/scholarship.js
// Single source of truth for scholarship tier + bonus calculation.
// Server routes AND the test script both use this so results can never drift.

const TIERS = [
  { min: 9.5, tier: 'Platinum Scholar', percent: 100, color: '#a78bfa' },
  { min: 9.0, tier: 'Gold Scholar', percent: 90, color: '#fbbf24' },
  { min: 8.5, tier: 'Silver Scholar', percent: 75, color: '#94a3b8' },
  { min: 8.0, tier: 'Merit Excellence', percent: 60, color: '#34d399' },
  { min: 7.5, tier: 'Merit Honor', percent: 45, color: '#60a5fa' },
  { min: 7.0, tier: 'Merit Award', percent: 30, color: '#fb923c' },
  { min: 6.0, tier: 'Merit Support', percent: 15, color: '#f472b6' },
  { min: 0, tier: 'Not Eligible', percent: 0, color: '#ef4444' },
];

const BONUS = { international: 8, national: 5, state: 3, district: 1, none: 0 };
const MAX_ANNUAL_AMOUNT = 120000; // ₹1,20,000 at 100%

// Government Reservation & Need-Based Scheme — mirrors how real Indian
// post-matric scholarship schemes work: an extra top-up for reserved-category
// students under an income ceiling, on top of (not instead of) merit.
const RESERVED_CATEGORIES = ['SC', 'ST', 'OBC'];
const GOVT_SCHEME_INCOME_CEILING = 250000; // ₹2.5 lakh/year, common real-world threshold
const GOVT_SCHEME_BONUS = 5;

function getTier(cgpa) {
  const found = TIERS.find((t) => cgpa >= t.min);
  return found || TIERS[TIERS.length - 1];
}

function getBonus(extracurricular) {
  return BONUS[extracurricular] || 0;
}

function isGovtSchemeEligible(category, income) {
  const incomeNum = parseFloat(income);
  return RESERVED_CATEGORIES.includes(category) && Number.isFinite(incomeNum) && incomeNum <= GOVT_SCHEME_INCOME_CEILING;
}

/**
 * Calculate the full scholarship result for a student, combining three
 * named programs so the award has a real, explainable breakdown instead of
 * one opaque number:
 *   1. Merit Scholarship        — CGPA-based tier (base %)
 *   2. Sports Excellence Bonus  — extracurricular achievement level
 *   3. Government Scheme Bonus  — reserved category + income ceiling
 * Throws if cgpa is not a finite number in [0, 10].
 */
function calculateScholarship(cgpaInput, extracurricular, category, income) {
  const cgpa = parseFloat(cgpaInput);
  if (!Number.isFinite(cgpa) || cgpa < 0 || cgpa > 10) {
    throw new Error('CGPA must be a number between 0 and 10');
  }

  const { tier, percent: basePercent, color } = getTier(cgpa);
  const sportsBonus = getBonus(extracurricular);
  const govtEligible = isGovtSchemeEligible(category, income);
  const govtBonus = govtEligible ? GOVT_SCHEME_BONUS : 0;

  const percent = Math.min(100, basePercent + sportsBonus + govtBonus);
  const annualAmount = Math.round((percent / 100) * MAX_ANNUAL_AMOUNT);

  const breakdown = [{ label: 'Merit Scholarship', detail: tier, percent: basePercent }];
  if (sportsBonus > 0) breakdown.push({ label: 'Sports Excellence Bonus', detail: extracurricular + '-level achievement', percent: sportsBonus });
  if (govtBonus > 0) breakdown.push({ label: 'Government Scheme Bonus', detail: category + ' category, income-verified', percent: govtBonus });

  return {
    tier, percent, color, annualAmount, cgpa,
    bonus: sportsBonus + govtBonus, // kept for backward compatibility with older callers
    sportsBonus, govtBonus, govtEligible, breakdown,
  };
}

module.exports = {
  calculateScholarship, getTier, getBonus, isGovtSchemeEligible,
  TIERS, BONUS, MAX_ANNUAL_AMOUNT, RESERVED_CATEGORIES, GOVT_SCHEME_INCOME_CEILING, GOVT_SCHEME_BONUS,
};
