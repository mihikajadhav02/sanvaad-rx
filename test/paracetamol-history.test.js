// GP feedback (12 Dec): Paracetamol kept being added. Cause: "Dolo li thi" / "Crocin khayi thi" / "Calpol
// diya tha" (a medicine already taken at home) was read as a prescription. History is never prescribed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDoctor } from '../server/parser.js';
import { classifySpeaker } from '../server/conversation.js';

const adds = (t) => parseDoctor(t).filter((a) => a.type === 'add_med').map((a) => `${a.med.generic}${a.med.frequency ? ` ${a.med.frequency}` : ''}`);

test('a medicine already taken / given at home is not prescribed (Hinglish, Marathi, English, Hindi script)', () => {
  for (const t of ['Maine kal raat Dolo li thi', 'mi kal Dolo ghetli', 'I took a Crocin last night', 'Crocin khayi thi', 'calpol diya tha bachche ko', 'Dolo 650 do din tak li thi', 'मैंने डोलो ली थी']) {
    assert.deepEqual(adds(t), [], t);
  }
});

test('the same line with a real order still prescribes it', () => {
  assert.deepEqual(adds('Dolo li thi, ab Dolo 650 teen baar teen din'), ['Paracetamol 1-1-1']);
  assert.deepEqual(adds('Dolo ghetli hoti, aata Dolo 650 don vela teen divas ghya'), ['Paracetamol 1-0-1']);
  assert.deepEqual(adds('Paracetamol 650 teen baar paanch din'), ['Paracetamol 1-1-1']);
});

test('history lines are the patient (or family) speaking, so they become a question for the doctor at most', () => {
  for (const t of ['Crocin khayi thi', 'calpol diya tha bachche ko', 'Maine kal raat Dolo li thi']) assert.equal(classifySpeaker(t).speaker, 'patient', t);
});
