import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySpeaker, isAboutPatient } from '../server/conversation.js';

test('doctor dictating about the patient in the third person is the doctor, not the patient', () => {
  for (const t of ['Patient ko teen din se bukhar aur khansi hai.', 'Pt has fever since 2 days', 'The patient complains of headache.', 'पेशंटला दोन दिवसांपासून ताप आहे.']) {
    assert.equal(classifySpeaker(t).speaker, 'doctor', t);
    assert.ok(isAboutPatient(t), t);
  }
});

test('the patient talking about themselves is still the patient', () => {
  for (const t of ['Mujhe teen din se bukhar hai', 'मला दोन दिवसांपासून ताप आहे', 'I have had a cough for a week']) {
    assert.equal(classifySpeaker(t).speaker, 'patient', t);
    assert.ok(!isAboutPatient(t), t);
  }
});

test('the AI speaker pass cannot move a clear doctor order to the patient (the order would be lost)', async () => {
  const { isDoctorOrder } = await import('../server/conversation.js');
  for (const t of ['दो दिन का मेडिकल सर्टिफिकेट दे दो।', 'And दो दिन का मेडिकल सर्टिफिकेट दे दो।', 'Do din ka medical certificate de do.', 'CBC karwa lo.', 'Paanch din baad follow up.', 'Diagnosis acute bronchitis.', 'Amoxicillin ki jagah Azithromycin 500 roz ek baar teen din.']) {
    assert.ok(isDoctorOrder(t), t);
  }
  for (const t of ['मला तीन दिवसांपासून ताप आणि खोकला आहे.', 'Haan doctor sahab.', 'Dolo li thi kal raat ko.']) assert.ok(!isDoctorOrder(t), t);
});
