// Runs a seeded patient's `demo` block through the real pipeline (parse -> draft -> safety).
// Used by the acceptance tests now and by the "Play sample visit" buttons in Phase 4.
import { parseDoctor, parsePatient } from './parser.js';
import { emptyDraft, applyActions, addComplaint } from './draft.js';
import { checkSafety, canApprove } from './safety.js';

export function runDemoScenario(patient, { templates = [], today } = {}) {
  const demo = patient.demo || {};
  const ctx = { patient, templates, today };
  const steps = [];
  let draft = emptyDraft(patient);

  if (demo.doctorStarts) {
    const actions = parseDoctor(demo.doctorStarts, ctx);
    steps.push({ speaker: 'doctor', text: demo.doctorStarts, actions });
  }
  if (demo.patientSays) {
    const complaint = parsePatient(demo.patientSays.replace(/^\([^)]*\)\s*/, ''));
    draft = addComplaint(draft, complaint);
    steps.push({ speaker: 'patient', text: demo.patientSays, complaint });
  }
  if (demo.doctorSays) {
    const r = applyActions(draft, parseDoctor(demo.doctorSays, ctx), { ...ctx, mode: 'dictation' });
    draft = r.draft;
    const flags = checkSafety(draft, patient);
    steps.push({ speaker: 'doctor', text: demo.doctorSays, changes: r.changes, commands: r.commands, draft, flags, canApprove: canApprove(flags) });
  }
  if (demo.thenDoctorSays) {
    const r = applyActions(draft, parseDoctor(demo.thenDoctorSays, ctx), { ...ctx, mode: 'edit' });
    draft = r.draft;
    const flags = checkSafety(draft, patient);
    steps.push({ speaker: 'doctor', text: demo.thenDoctorSays, changes: r.changes, commands: r.commands, draft, flags, canApprove: canApprove(flags) });
  }
  const flags = checkSafety(draft, patient);
  return { steps, draft, flags, canApprove: canApprove(flags) };
}
