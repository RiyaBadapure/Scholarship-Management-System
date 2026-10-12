// lib/documentTypes.js
// Single source of truth for which documents an applicant must upload.
// `required(ctx)` decides conditionally — ctx = { category, hasEducationGap }

const DOCUMENT_TYPES = [
  {
    key: 'aadhaar',
    label: 'Aadhaar Card',
    description: 'Linked with your mobile number and bank account',
    required: () => true,
  },
  {
    key: 'marksheet',
    label: 'Marksheet / Passing Certificate',
    description: 'Class 10, Class 12, or previous qualifying semester/year',
    required: () => true,
  },
  {
    key: 'enrollment',
    label: 'Enrollment Proof',
    description: 'College admission confirmation letter, fee receipt, or bonafide certificate',
    required: () => true,
  },
  {
    key: 'income',
    label: 'Income Certificate / Form 16',
    description: 'Issued by a competent authority (e.g. Tehsildar)',
    required: () => true,
  },
  {
    key: 'bank',
    label: 'Bank Passbook / Statement',
    description: "Nationalized bank account in the student's name, Aadhaar-seeded",
    required: () => true,
  },
  {
    key: 'caste',
    label: 'Caste Certificate',
    description: 'Required for SC / ST / OBC applicants, issued by the competent state authority',
    required: (ctx) => ['SC', 'ST', 'OBC'].includes(ctx.category),
  },
  {
    key: 'nonCreamyLayer',
    label: 'Non-Creamy Layer Certificate',
    description: 'Required for OBC applicants',
    required: (ctx) => ctx.category === 'OBC',
  },
  {
    key: 'domicile',
    label: 'Domicile / Residence Certificate',
    description: 'Proof of state residency (only if required by the specific scholarship scheme)',
    required: () => false,
  },
  {
    key: 'gap',
    label: 'Gap Certificate',
    description: 'Required if there was a break in your continuous education',
    required: (ctx) => ctx.hasEducationGap === true || ctx.hasEducationGap === 'true',
  },
  {
    key: 'extracurricular',
    label: 'Sports / Extracurricular Achievement Certificate',
    description: 'Issued by your institution, sports authority, or event organizer for the level you selected (district/state/national)',
    required: (ctx) => !!ctx.extracurricular && ctx.extracurricular !== 'none',
  },
];

const CATEGORIES = ['General', 'SC', 'ST', 'OBC'];

function getDocumentList(ctx = {}) {
  return DOCUMENT_TYPES.map((d) => ({
    key: d.key,
    label: d.label,
    description: d.description,
    required: !!d.required(ctx),
  }));
}

function getRequiredKeys(ctx = {}) {
  return DOCUMENT_TYPES.filter((d) => d.required(ctx)).map((d) => d.key);
}

function isValidDocKey(key) {
  return DOCUMENT_TYPES.some((d) => d.key === key);
}

module.exports = { DOCUMENT_TYPES, CATEGORIES, getDocumentList, getRequiredKeys, isValidDocKey };
