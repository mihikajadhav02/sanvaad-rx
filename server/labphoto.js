// Validates values read from a lab report photo. Nothing reaches the draft until the doctor confirms.
const RANGES = {
  fastingSugar: [40, 600, 'mg/dL'], ppSugar: [40, 700, 'mg/dL'], randomSugar: [40, 700, 'mg/dL'],
  hba1c: [3, 20, '%'], tsh: [0.005, 150, 'mIU/L'],
  totalCholesterol: [50, 600, 'mg/dL'], ldl: [10, 400, 'mg/dL'], hdl: [5, 150, 'mg/dL'], triglycerides: [20, 3000, 'mg/dL'],
};
export const LAB_LABEL = {
  bp: 'BP', fastingSugar: 'Fasting sugar', ppSugar: 'PP sugar', randomSugar: 'Sugar', hba1c: 'HbA1c', tsh: 'TSH',
  totalCholesterol: 'Total cholesterol', ldl: 'LDL', hdl: 'HDL', triglycerides: 'Triglycerides',
};

/** Keep only plausible, clearly printed values. Returns { values: [{field,label,value,unit,printedAs}], rejected: [] }. */
export function validateLabValues(data) {
  const values = [];
  const rejected = [];
  const seen = new Set();
  for (const v of data?.values || []) {
    if (seen.has(v.field)) continue;
    if (v.field === 'bp') {
      const m = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})\s*$/.exec(String(v.value));
      if (m && +m[1] >= 70 && +m[1] <= 260 && +m[2] >= 40 && +m[2] <= 160 && +m[1] > +m[2]) values.push({ field: 'bp', label: 'BP', value: `${+m[1]}/${+m[2]}`, unit: 'mmHg', printedAs: v.printed_as });
      else rejected.push(`${v.printed_as}: ${v.value}`);
      seen.add('bp');
      continue;
    }
    const r = RANGES[v.field];
    const n = Number(String(v.value).replace(/[^\d.]/g, ''));
    if (!r || !Number.isFinite(n) || n < r[0] || n > r[1]) {
      rejected.push(`${v.printed_as}: ${v.value}`);
      continue;
    }
    values.push({ field: v.field, label: LAB_LABEL[v.field], value: n, unit: r[2], printedAs: v.printed_as });
    seen.add(v.field);
  }
  return { values, rejected };
}
