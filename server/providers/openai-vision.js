// Lab report photo -> structured values (OpenAI, Responses API, image input + strict JSON schema).
// The image is sent once and never stored. Values are validated by the caller and must be
// confirmed by the doctor before they reach the draft.
import { config, getOpenAIKey } from '../config.js';

const URL = 'https://api.openai.com/v1/responses';

export const LAB_FIELDS = ['bp', 'fastingSugar', 'ppSugar', 'randomSugar', 'hba1c', 'tsh', 'totalCholesterol', 'ldl', 'hdl', 'triglycerides'];

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_lab_report', 'report_date', 'values'],
  properties: {
    is_lab_report: { type: 'boolean' },
    report_date: { type: ['string', 'null'], description: 'YYYY-MM-DD if printed on the report' },
    values: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['field', 'value', 'unit', 'printed_as'],
        properties: {
          field: { type: 'string', enum: LAB_FIELDS },
          value: { type: 'string', description: 'number as printed, or "140/90" for BP' },
          unit: { type: ['string', 'null'] },
          printed_as: { type: 'string', description: 'the test name exactly as printed on the report' },
        },
      },
    },
  },
};

const INSTRUCTIONS = `Read this photo of an Indian lab report or BP/sugar record. Extract ONLY these values if they are clearly printed: blood pressure (bp, "systolic/diastolic"), fasting sugar (fastingSugar, mg/dL), post-prandial sugar (ppSugar), random sugar (randomSugar), HbA1c (hba1c, %), TSH (tsh, mIU/L), total cholesterol, LDL, HDL, triglycerides (mg/dL).
Copy numbers exactly as printed. Do not guess unreadable values; leave them out. Ignore reference ranges. If the image is not a lab report, return is_lab_report false and no values.`;

export async function extractLabValues(image, mimeType, { timeoutMs = 25000 } = {}) {
  const key = getOpenAIKey();
  if (!key) throw Object.assign(new Error('OpenAI key not set'), { status: 503 });
  const dataUrl = `data:${mimeType};base64,${Buffer.from(image).toString('base64')}`;
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.models.vision,
        instructions: INSTRUCTIONS,
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'Extract the values.' }, { type: 'input_image', image_url: dataUrl }] }],
        text: { format: { type: 'json_schema', name: 'lab_values', strict: true, schema: SCHEMA } },
        max_output_tokens: 2000,
        store: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw Object.assign(new Error(e.name === 'TimeoutError' ? `OpenAI took over ${timeoutMs / 1000} s` : `network error (${e.cause?.code || e.message})`), { status: 504 });
  }
  const json = await res.json().catch(() => ({}));
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    const msg = String(json?.error?.message || `HTTP ${res.status}`).replace(/\bsk-[\w*.-]+/g, '[key]').slice(0, 300);
    console.warn(`[vision] OpenAI error ${res.status}: ${msg} · model=${config.models.vision} request-id=${res.headers.get('x-request-id') || '-'}`);
    throw Object.assign(new Error(`OpenAI ${res.status}: ${msg}`), { status: res.status });
  }
  const text = json.output_text || (json.output || []).flatMap((o) => o.content || []).find((c) => c.type === 'output_text')?.text;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw Object.assign(new Error('OpenAI returned no valid JSON'), { status: 502 });
  }
  console.log(`[vision] ${ms} ms model=${json.model || config.models.vision} values=${data.values?.length ?? 0}`);
  return { data, ms, model: json.model || config.models.vision };
}
