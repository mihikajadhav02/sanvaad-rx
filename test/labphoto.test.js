// Group D: lab report photo values are validated and only saved after the doctor confirms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateLabValues } from '../server/labphoto.js';

test('plausible values kept, implausible or unreadable ones rejected', () => {
  const { values, rejected } = validateLabValues({ values: [
    { field: 'hba1c', value: '7.8', unit: '%', printed_as: 'HbA1c' },
    { field: 'fastingSugar', value: '142 mg/dL', unit: 'mg/dL', printed_as: 'Glucose Fasting' },
    { field: 'bp', value: '138/88', unit: 'mmHg', printed_as: 'BP' },
    { field: 'ldl', value: '1600', unit: 'mg/dL', printed_as: 'LDL' },
    { field: 'tsh', value: '??', unit: null, printed_as: 'TSH' },
    { field: 'bp', value: '88/138', unit: null, printed_as: 'BP (second)' },
  ] });
  assert.deepEqual(values.map((v) => [v.field, v.value]), [['hba1c', 7.8], ['fastingSugar', 142], ['bp', '138/88']]);
  assert.deepEqual(rejected, ['LDL: 1600', 'TSH: ??']);
});
