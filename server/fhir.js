// FHIR R4 export of one visit (the latest confirmed version), structured so it could later be
// pushed to ABDM / linked to the patient's ABHA. No real ABDM integration: this is a file export.
// A "document" Bundle: Composition (OP consultation note) first, then Patient, Practitioner,
// Organization, Encounter, Condition (complaints, diagnosis), MedicationRequest, Observation (vitals).
import { randomUUID } from 'node:crypto';
import { dosesPerDay, printName } from './drugs.js';
import { printLine } from './lang.js';

const LOINC = 'http://loinc.org';
const UCUM = 'http://unitsofmeasure.org';
const urn = () => `urn:uuid:${randomUUID()}`;

// Vital signs with LOINC codes and UCUM units.
const VITALS = {
  tempF: { code: '8310-5', display: 'Body temperature', unit: '[degF]', human: '°F', cat: 'vital-signs' },
  pulse: { code: '8867-4', display: 'Heart rate', unit: '/min', human: 'beats/min', cat: 'vital-signs' },
  spo2: { code: '59408-5', display: 'Oxygen saturation in Arterial blood by Pulse oximetry', unit: '%', human: '%', cat: 'vital-signs' },
  weightKg: { code: '29463-7', display: 'Body weight', unit: 'kg', human: 'kg', cat: 'vital-signs' },
  fastingSugar: { code: '1558-6', display: 'Fasting glucose [Mass/volume] in Serum or Plasma', unit: 'mg/dL', human: 'mg/dL', cat: 'laboratory' },
  ppSugar: { code: '1521-4', display: 'Glucose [Mass/volume] in Serum or Plasma --2 hours post meal', unit: 'mg/dL', human: 'mg/dL', cat: 'laboratory' },
  randomSugar: { code: '2339-0', display: 'Glucose [Mass/volume] in Blood', unit: 'mg/dL', human: 'mg/dL', cat: 'laboratory' },
  hba1c: { code: '4548-4', display: 'Hemoglobin A1c/Hemoglobin.total in Blood', unit: '%', human: '%', cat: 'laboratory' },
  tsh: { code: '3016-3', display: 'Thyrotropin [Units/volume] in Serum or Plasma', unit: 'm[IU]/L', human: 'mIU/L', cat: 'laboratory' },
};
const category = (c) => [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: c, display: c === 'vital-signs' ? 'Vital Signs' : 'Laboratory' }] }];
const GENDER = { M: 'male', F: 'female', O: 'other' };
const FOOD = { After: 'Take after food', Before: 'Take before food (empty stomach)', Any: 'Take with or without food' };

function dosage(m) {
  const d = { text: printLine(m, 'en') };
  if (m.frequency === 'SOS') d.asNeededBoolean = true;
  const timing = {};
  const per = dosesPerDay(m.frequency);
  if (per) Object.assign(timing, { frequency: per, period: 1, periodUnit: 'd' });
  if (m.frequency === 'Weekly') Object.assign(timing, { frequency: 1, period: 1, periodUnit: 'wk' });
  if (m.durationDays != null) timing.boundsDuration = { value: m.durationDays, unit: 'd', system: UCUM, code: 'd' };
  if (Object.keys(timing).length) d.timing = { repeat: timing, ...(m.frequency && m.frequency !== 'SOS' ? { code: { text: m.frequency } } : {}) };
  if (m.food && FOOD[m.food]) d.additionalInstruction = [{ text: FOOD[m.food] }];
  if (m.doseValue != null) d.doseAndRate = [{ doseQuantity: { value: m.doseValue, unit: m.doseUnit || 'tablet' } }];
  return [d];
}

/**
 * Build the Bundle. `draft` is the latest confirmed version; `session` gives times and the visit id.
 */
export function visitBundle({ session, draft, patient, doctor, now = new Date().toISOString() }) {
  const ids = { patient: urn(), practitioner: urn(), org: urn(), encounter: urn(), composition: urn() };
  const ref = (k) => ({ reference: ids[k] });
  const entries = [];
  const add = (fullUrl, resource) => entries.push({ fullUrl, resource });

  // ABHA: only a real 14-digit ABHA number becomes an identifier (the demo records hold just a link
  // status, which is kept as an extension; no number is ever invented).
  const abhaNo = [patient.abhaNumber, patient.abha].map((x) => String(x ?? '')).find((x) => /^\d{2}-?\d{4}-?\d{4}-?\d{4}$/.test(x)) || null;
  add(ids.patient, {
    resourceType: 'Patient',
    identifier: [
      { system: 'https://sanvaad-rx.local/patient-id', value: patient.id },
      ...(abhaNo ? [{ system: 'https://healthid.ndhm.gov.in', value: abhaNo }] : []),
    ],
    ...(patient.abha ? { extension: [{ url: 'https://sanvaad-rx.local/fhir/abha-link-status', valueString: String(patient.abha) }] } : {}),
    name: [{ text: patient.name }],
    ...(GENDER[patient.sex] ? { gender: GENDER[patient.sex] } : {}),
    ...(patient.phone ? { telecom: [{ system: 'phone', value: patient.phone }] } : {}),
    ...(patient.language ? { communication: [{ language: { coding: [{ system: 'urn:ietf:bcp:47', code: `${patient.language}-IN` }] }, preferred: true }] } : {}),
  });
  add(ids.practitioner, {
    resourceType: 'Practitioner',
    identifier: [{ system: 'https://sanvaad-rx.local/medical-registration', value: doctor.registrationNo }],
    name: [{ text: doctor.name }],
    qualification: doctor.qualifications ? [{ code: { text: doctor.qualifications } }] : undefined,
  });
  add(ids.org, { resourceType: 'Organization', name: doctor.clinic?.name, telecom: doctor.clinic?.phone ? [{ system: 'phone', value: doctor.clinic.phone }] : undefined, address: doctor.clinic?.address ? [{ text: doctor.clinic.address }] : undefined });
  add(ids.encounter, {
    resourceType: 'Encounter',
    status: 'finished',
    class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
    subject: ref('patient'),
    participant: [{ individual: ref('practitioner') }],
    serviceProvider: ref('org'),
    period: { start: session.startedAt, end: session.updatedAt || session.approvedAt || now },
  });

  const sections = { complaints: [], diagnosis: [], meds: [], vitals: [], advice: [] };
  for (const c of draft.complaints || []) {
    const u = urn();
    add(u, { resourceType: 'Condition', clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active' }] }, category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-category', code: 'problem-list-item', display: 'Problem List Item' }] }], code: { text: c.en || c.original }, ...(c.original && c.en && c.original !== c.en ? { note: [{ text: `Patient's words: ${c.original}` }] } : {}), subject: ref('patient'), encounter: ref('encounter') });
    sections.complaints.push(u);
  }
  if (draft.diagnosis) {
    const u = urn();
    add(u, { resourceType: 'Condition', clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active' }] }, category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-category', code: 'encounter-diagnosis', display: 'Encounter Diagnosis' }] }], code: { text: draft.diagnosis }, subject: ref('patient'), encounter: ref('encounter') });
    sections.diagnosis.push(u);
  }
  for (const m of draft.medicines || []) {
    const u = urn();
    add(u, {
      resourceType: 'MedicationRequest',
      status: 'active',
      intent: 'order',
      medicationCodeableConcept: { text: printName(m) },
      subject: ref('patient'),
      encounter: ref('encounter'),
      authoredOn: session.updatedAt || session.approvedAt || now,
      requester: ref('practitioner'),
      dosageInstruction: dosage(m),
      ...(m.brand ? { note: [{ text: `Brand: ${m.brand}. Generic medicines with the same salt and strength may be used.` }] } : {}),
    });
    sections.meds.push(u);
  }
  const v = draft.vitals || {};
  const obs = (u, body) => add(u, { resourceType: 'Observation', status: 'final', subject: ref('patient'), encounter: ref('encounter'), effectiveDateTime: session.startedAt, ...body });
  if (v.bp && /^\d+\/\d+$/.test(v.bp)) {
    const [sys, dia] = v.bp.split('/').map(Number);
    const u = urn();
    obs(u, {
      category: category('vital-signs'),
      code: { coding: [{ system: LOINC, code: '85354-9', display: 'Blood pressure panel with all children optional' }], text: 'Blood pressure' },
      component: [
        { code: { coding: [{ system: LOINC, code: '8480-6', display: 'Systolic blood pressure' }] }, valueQuantity: { value: sys, unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
        { code: { coding: [{ system: LOINC, code: '8462-4', display: 'Diastolic blood pressure' }] }, valueQuantity: { value: dia, unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
      ],
    });
    sections.vitals.push(u);
  }
  for (const [k, spec] of Object.entries(VITALS)) {
    if (v[k] == null || !Number.isFinite(Number(v[k]))) continue;
    const u = urn();
    obs(u, { category: category(spec.cat), code: { coding: [{ system: LOINC, code: spec.code, display: spec.display }] }, valueQuantity: { value: Number(v[k]), unit: spec.human, system: UCUM, code: spec.unit } });
    sections.vitals.push(u);
  }

  const section = (title, code, refs, text) => (refs.length || text ? { title, code: { coding: [{ system: LOINC, code }] }, ...(refs.length ? { entry: refs.map((reference) => ({ reference })) } : {}), ...(text ? { text: { status: 'generated', div: `<div xmlns="http://www.w3.org/1999/xhtml">${String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</div>` } } : {}) } : null);
  const advice = (draft.advice || []).map((a) => a.text || a.original).filter(Boolean);
  const composition = {
    resourceType: 'Composition',
    status: 'final',
    type: { coding: [{ system: LOINC, code: '11488-4', display: 'Consult note' }], text: 'OP consultation' },
    subject: ref('patient'),
    encounter: ref('encounter'),
    date: session.updatedAt || session.approvedAt || now,
    author: [ref('practitioner')],
    custodian: ref('org'),
    title: `OP consultation · ${patient.name}`,
    ...(session.versions?.length > 1 ? { extension: [{ url: 'https://sanvaad-rx.local/fhir/prescription-version', valueInteger: session.versions.length }] } : {}),
    section: [
      section('Chief complaints', '10154-3', sections.complaints),
      section('Diagnosis', '29548-5', sections.diagnosis),
      section('Medications', '10160-0', sections.meds),
      section('Vital signs', '8716-3', sections.vitals),
      section('Plan of care', '18776-5', [], [advice.length ? `Advice: ${advice.join('; ')}` : '', draft.tests?.length ? `Tests: ${draft.tests.join(', ')}` : '', draft.followUp?.date ? `Follow-up: ${draft.followUp.date}` : ''].filter(Boolean).join('. ')),
    ].filter(Boolean),
  };
  entries.unshift({ fullUrl: ids.composition, resource: composition });
  // Drop undefined fields so the JSON is clean.
  const clean = (o) => JSON.parse(JSON.stringify(o));
  return clean({
    resourceType: 'Bundle',
    id: session.id,
    meta: { lastUpdated: now },
    identifier: { system: 'https://sanvaad-rx.local/visit', value: session.id },
    type: 'document',
    timestamp: now,
    entry: entries,
  });
}
