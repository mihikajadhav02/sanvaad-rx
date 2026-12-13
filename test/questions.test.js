// Patient questions answered only from the prescription; WhatsApp message and links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerQuestion, shareMessage, shareTargets, waPhone, ESCALATE } from '../server/questions.js';

const priya = { medicines: [{ id: 'm1', generic: 'Nitrofurantoin', brand: 'Niftran', form: 'capsule', frequency: '1-0-1', durationDays: 5, food: 'After', source: 'template' }], tests: ['Urine routine'], followUp: { date: '2026-12-04' } };
const ramesh = { medicines: [
  { id: 'm1', generic: 'Paracetamol', brand: 'Dolo 650', form: 'tablet', frequency: '1-1-1', durationDays: 5, food: 'After' },
  { id: 'm2', generic: 'Azithromycin', form: 'tablet', frequency: '1-0-0', durationDays: 3, food: null },
], tests: [], followUp: null };

test('Priya: "khaane se pehle ya baad?" is answered from her prescription (khaane ke baad)', () => {
  const r = answerQuestion(priya, 'Ye goli khaane se pehle leni hai ya baad mein?');
  assert.equal(r.answered, true);
  assert.equal(r.intent, 'food');
  assert.equal(r.lang, 'hg');
  assert.equal(r.answer, 'Nitrofurantoin khaane ke baad leni hai.');
});

test('the same question in Marathi, Hindi and English', () => {
  assert.equal(answerQuestion(priya, 'ही गोळी जेवणापूर्वी घ्यायची की जेवणानंतर?').answer, 'नायट्रोफ्युरँटॉइन जेवणानंतर घ्या.');
  assert.equal(answerQuestion(priya, 'यह गोली खाने से पहले लेनी है या बाद में?').answer, 'नायट्रोफ्युरँटॉइन खाने के बाद लीजिए।');
  assert.equal(answerQuestion(priya, 'Should I take this before or after food?').answer, 'Take Nitrofurantoin after food.');
});

test('times, duration and "when" questions; named medicine picks that one', () => {
  assert.equal(answerQuestion(ramesh, 'Paracetamol kitni baar leni hai?').answer, 'Paracetamol din mein teen baar.');
  assert.equal(answerQuestion(ramesh, 'Azithromycin kitne din leni hai?').answer, 'Azithromycin 3 din tak leni hai.');
  assert.equal(answerQuestion(ramesh, 'अझिथ्रोमायसिन कधी घ्यायची?').answer, 'अझिथ्रोमायसिन: सकाळी एक गोळी, तीन दिवस.');
  assert.equal(answerQuestion(ramesh, 'How many days do I take paracetamol?').answer, 'Paracetamol: for five days.');
});

test('anything the prescription does not answer goes to the doctor', () => {
  for (const q of ['Daaru pi sakta hoon?', 'Ye goli kis liye hai?', 'Side effects kya hain?', 'Mera BP kaisa hai?']) {
    const r = answerQuestion(ramesh, q);
    assert.equal(r.answered, false, q);
    assert.equal(r.answer, ESCALATE.hg, q);
  }
  // Food not written on the prescription: do not guess.
  assert.equal(answerQuestion(ramesh, 'Azithromycin khaane se pehle ya baad?').answered, false);
  assert.equal(ESCALATE.hg, 'Yeh sawaal main doctor ko bhej deti hoon.');
});

test('WhatsApp: short message in the patient language with a link to their prescription; patient and family links', () => {
  const p = { name: 'Ramesh Patil', phone: '+91 90000 00011', language: 'mr', currentMeds: [], family: [{ name: 'Sagar Patil', relation: 'son', phone: '+91 90000 00012', getsMessages: true }] };
  const msg = shareMessage(ramesh, p, { name: 'Dr. Anjali Deshpande' }, 'mr', { link: 'http://localhost:3000/p/abc', date: '2026-11-29' });
  assert.match(msg, /^नमस्कार Ramesh, Dr\. Anjali Deshpande यांचं औषधपत्र \(29 नोव्हेंबर\):/);
  assert.match(msg, /💊 पॅरासिटामॉल, जी डोलो नावाने मिळते: सकाळी, दुपारी आणि रात्री एक-एक गोळी, जेवणानंतर, पाच दिवस\./);
  assert.match(msg, /औषधपत्र पहा, आवाज ऐका आणि PDF घ्या: http:\/\/localhost:3000\/p\/abc$/);
  assert.deepEqual(shareTargets(p).map((t) => t.relation), ['patient', 'son']);
  assert.equal(waPhone('+91 90000 00012'), '919000000012');
  assert.equal(waPhone('9000000012'), '919000000012');
  // A child's record uses the mother's number: one link, not two.
  const aarav = { name: 'Aarav', phone: '+91 90000 00021', family: [{ name: 'Neha', relation: 'mother', phone: '+91 90000 00021', getsMessages: true }] };
  assert.equal(shareTargets(aarav).length, 1);
});

