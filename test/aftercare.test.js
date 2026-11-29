// Group C: refill alerts, reminder schedule, follow-up attendance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { refillStatus, reminderSchedule, reminderText, activeMeds, followUpAttendance, REFILL_TEXT } from '../server/aftercare.js';

const seed = JSON.parse(fs.readFileSync(new URL('../demo-data/seed.json', import.meta.url), 'utf8'));
const P = Object.fromEntries(seed.patients.map((p) => [p.id, p]));

test('refill: estimated 30 days from the last visit, known when continued for a set period', () => {
  const r = refillStatus(P['p-ramesh'], '2026-11-30');
  assert.deepEqual(r.map((x) => [x.generic, x.runsOut, x.daysLeft, x.estimated, x.alert]), [['Metformin', '2026-12-12', 12, true, true], ['Amlodipine', '2026-12-12', 12, true, true]]);
  const sunita = { ...P['p-sunita'], currentMeds: P['p-sunita'].currentMeds.map((m) => ({ ...m, till: '2026-12-03' })) };
  const s = refillStatus(sunita, '2026-11-30');
  assert.deepEqual([s[0].daysLeft, s[0].estimated, s[0].alert], [3, false, true]);
  assert.equal(REFILL_TEXT.en(s[0]), 'Levothyroxine runs out in 3 days. Reorder? Say "yes".');
  assert.equal(REFILL_TEXT.mr(s[0]), 'लेव्होथायरॉक्सिन तीन दिवसांत संपेल. पुन्हा मागवायची का? "हो" म्हणा.');
  // Courses (short prescriptions) never trigger refills.
  assert.equal(refillStatus({ visits: [], currentMeds: [{ generic: 'Paracetamol', course: true, till: '2026-12-01' }] }, '2026-11-30').length, 0);
});

test('reminder schedule by time of day and the spoken reminder (Marathi)', () => {
  const draft = { medicines: [{ generic: 'Paracetamol', form: 'tablet', frequency: '1-1-1', food: 'After' }, { generic: 'Azithromycin', form: 'tablet', frequency: '1-0-0' }] };
  const meds = activeMeds(draft, P['p-ramesh'], '2026-11-30');
  assert.deepEqual(meds.map((m) => m.generic), ['Paracetamol', 'Azithromycin', 'Metformin', 'Amlodipine']);
  const sch = reminderSchedule(meds, 'mr');
  assert.deepEqual(sch.map((x) => [x.label, x.items.map((i) => i.name)]), [
    ['सकाळी', ['पॅरासिटामॉल', 'अझिथ्रोमायसिन', 'मेटफॉर्मिन', 'अम्लोडिपिन']],
    ['दुपारी', ['पॅरासिटामॉल']],
    ['रात्री', ['पॅरासिटामॉल', 'मेटफॉर्मिन']],
  ]);
  assert.match(reminderText(sch, 'Ramesh Patil', 'mr'), /^Ramesh, आजची औषधं\. सकाळी: पॅरासिटामॉल एक गोळी, जेवणानंतर; /);
  const weekly = reminderSchedule(activeMeds({ medicines: [] }, P['p-sunita'], '2026-11-30'), 'en');
  assert.deepEqual(weekly.map((x) => x.label), ['Morning', 'Once a week']);
});

test('follow-up attendance: on time within 2 days of the due date, late after', () => {
  const p = { pending: [{ type: 'followup', text: 'Follow-up 28 Nov', due: '2026-11-28' }, { type: 'followup', text: 'Cardiology review due Jan 2027' }] };
  assert.deepEqual(followUpAttendance(p, '2026-11-30').map((a) => [a.due, a.onTime]), [['2026-11-28', true]]);
  assert.deepEqual(followUpAttendance(p, '2026-12-05').map((a) => [a.onTime, a.daysLate]), [[false, 7]]);
  assert.equal(followUpAttendance(p, '2026-11-01').length, 0); // not due yet: this visit is not the follow-up
});
