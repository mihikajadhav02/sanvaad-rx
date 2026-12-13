"""Clicks through every doctor flow in a real browser and checks what must (and must not) happen.
Run: start a server on a spare port with a temp DATA_DIR, then  python3 scripts/ui-check.py http://127.0.0.1:PORT
A fake microphone (SpeechRecognition stub) lets the test see exactly when the app is listening."""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:4178'
FAKE_MIC = """
window.__srs = []; window.__srLog = [];
class FakeSR { constructor(){ this.on=false; window.__srs.push(this); }
  start(){ this.on=true; window.__srLog.push('start'); setTimeout(()=>this.onstart&&this.onstart(),0); }
  stop(){ if(this.on){ this.on=false; window.__srLog.push('stop'); setTimeout(()=>this.onend&&this.onend(),0); } }
  abort(){ this.stop(); } }
window.webkitSpeechRecognition = FakeSR; window.SpeechRecognition = FakeSR;
// Headless Chrome never finishes speaking: end every utterance right away so the mic resumes as on a real laptop.
if (window.speechSynthesis) { const ss = window.speechSynthesis; ss.speak = (u) => { setTimeout(() => { u.onstart && u.onstart({}); u.onend && u.onend({}); }, 20); }; }
HTMLMediaElement.prototype.play = function () { setTimeout(() => this.dispatchEvent(new Event('ended')), 20); return Promise.resolve(); };
window.__listening = () => window.__srs.some((x) => x.on);
window.__say = (t) => { const r=[...window.__srs].reverse().find((x)=>x.on); if(!r) return false;
  const alt=[{transcript:t, confidence:0.95}]; alt.isFinal=true; alt[0]=alt[0];
  r.onresult && r.onresult({resultIndex:0, results:[Object.assign([{transcript:t,confidence:0.95}],{isFinal:true})]}); return true; };
"""
FORBIDDEN = ['rules parser', 'Drafting aid only', 'Rx time', 'Ask the patient first', 'Confirmed in', 'clean line', 'Tap Yes or No']
results = []
def check(name, ok, detail=''):
    results.append((name, bool(ok), detail)); print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))

def run(width):
    tag = 'phone' if width < 800 else 'desktop'
    with sync_playwright() as p:
        b = p.chromium.launch()
        # A normal Chrome user agent: the app only offers browser speech on Chrome/Edge (headless says 'HeadlessChrome').
        pg = b.new_page(viewport={'width': width, 'height': 900 if width > 800 else 844}, user_agent='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)[:160]))
        pg.add_init_script(FAKE_MIC)
        pg.goto(BASE + '/?mute=1'); pg.wait_for_timeout(1500)
        if pg.is_visible('#welcome-dialog'): pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        listening = lambda: pg.evaluate('window.__listening()')
        def openp(name):
            if width < 800 and not pg.is_visible('.queue-item'): pg.click('[data-tab=queue]'); pg.wait_for_timeout(400)
            pg.click(f'.queue-item:has-text("{name}")'); pg.wait_for_timeout(1000)
        def typed(t):
            pg.fill('#transcript-input', t); pg.press('#transcript-input', 'Enter'); pg.wait_for_timeout(900)
        def visible_text(): return pg.evaluate('document.body.innerText')

        # 1. Consent NO: the mic must stay off; the doctor can still type.
        openp('Ramesh')
        pg.click('[data-consent=no]'); pg.wait_for_timeout(1200)
        check(f'{tag}: consent NO keeps the mic off', not listening(), str(pg.evaluate('window.__srLog')))
        check(f'{tag}: consent NO shows ✗ on the step', pg.eval_on_selector('#visit-steps [data-step=consent]', 'e=>e.className') == 'declined')
        typed('Tab Azithromycin 500 once daily for 3 days.')
        check(f'{tag}: doctor can still type after NO', 'AZITHROMYCIN' in visible_text().upper())
        pg.wait_for_timeout(1500)
        check(f'{tag}: mic still off a moment later', not listening())

        # 2. A new patient never inherits the mic; consent YES starts listening.
        openp('Kamala')
        # Before consent the mic only listens for the spoken yes / no (voice consent).
        pg.click('[data-consent=yes]'); pg.wait_for_timeout(1500)
        check(f'{tag}: consent YES starts listening', listening(), str(pg.evaluate('window.__srLog')))
        pg.evaluate("window.__say('मला दोन दिवसांपासून ताप आहे')"); pg.wait_for_timeout(2500)
        check(f'{tag}: patient speech becomes a complaint', 'fever' in visible_text().lower())
        pg.evaluate("window.__say('Tab Paracetamol 650 teen baar paanch din')"); pg.wait_for_timeout(2500)
        check(f'{tag}: doctor speech becomes a medicine', 'PARACETAMOL' in visible_text().upper())
        n = pg.evaluate('window.__srLog.length')
        openp('Aarav')
        check(f'{tag}: switching patient stops the last patient\'s listening', 'stop' in pg.evaluate(f'window.__srLog.slice({n})'))
        pg.click('[data-consent=no]'); pg.wait_for_timeout(1200)
        check(f'{tag}: new patient says NO: mic off', not listening())

        # 3. Allergy: red alert blocks approval; saying the fix clears it; language stays Marathi.
        openp('Ramesh')
        typed('Patient ko teen din se bukhar aur khansi hai.')
        typed('Tab Amoxicillin 500 three times a day for 5 days.')
        check(f'{tag}: penicillin allergy alert shows', 'allergic to Penicillin' in visible_text())
        check(f'{tag}: approve blocked by the red alert', pg.is_disabled('#btn-approve'))
        typed('Amoxicillin hatao. Azithromycin 500 once daily for 3 days.')
        typed('Diagnosis acute bronchitis. Follow up after 5 days.')
        check(f'{tag}: alert cleared after the fix', 'allergic to Penicillin' not in visible_text())
        check(f'{tag}: Marathi patient stays Marathi', 'मराठी' in pg.inner_text('.consult-head, #consult') )
        check(f'{tag}: dictated complaint recorded', 'Fever and cough' in visible_text())
        for t in FORBIDDEN: check(f'{tag}: no "{t}" on screen', t not in visible_text())

        # 4. Approve: read back, confirm, hand-over first, typing box gone.
        pg.click('#btn-approve'); pg.wait_for_timeout(1200)
        check(f'{tag}: read-back opens', pg.is_visible('#confirm-dialog'))
        check(f'{tag}: read-back has no "?" days for SOS', '\t?\t' not in pg.inner_text('#confirm-card'))
        pg.click('#btn-confirm-yes'); pg.wait_for_timeout(1200)
        if pg.is_visible('#btn-confirm-close'): pg.click('#btn-confirm-close'); pg.wait_for_timeout(800)
        check(f'{tag}: hand-over panel shown', pg.is_visible('#handoff'))
        hb, db = pg.eval_on_selector('#handoff', 'e=>e.getBoundingClientRect().top'), pg.eval_on_selector('#draft', 'e=>e.getBoundingClientRect().top')
        check(f'{tag}: hand-over sits above the prescription', hb < db)
        check(f'{tag}: typing box hidden after approval', not pg.is_visible('#transcript-input'))
        check(f'{tag}: no "food?" on the approved prescription', 'food?' not in pg.inner_text('#draft'))
        btn = pg.query_selector('#handoff-explain'); btn.scroll_into_view_if_needed(); pg.wait_for_timeout(300)
        bb = btn.bounding_box(); top = pg.evaluate(f"document.elementFromPoint({bb['x']+bb['width']/2},{bb['y']+bb['height']/2})?.closest('#handoff-explain') != null")
        check(f'{tag}: Explain button not covered', top)

        # 5. Amend brings the typing box back.
        pg.click('#btn-amend'); pg.wait_for_timeout(600)
        pg.fill('#form-fields [name=reason]', 'Patient asked for a cheaper option'); pg.click('#form-submit'); pg.wait_for_timeout(1000)
        check(f'{tag}: amend reopens editing', pg.is_visible('#transcript-input'))

        # 6. Certificate only (no prescription needed).
        openp('Priya')
        pg.click('[data-consent=yes]'); pg.wait_for_timeout(800)
        if width < 800: pg.click('[data-tab-action=more]') if pg.is_visible('[data-tab-action=more]') else None
        pg.click('#more-menu summary') if pg.is_visible('#more-menu summary') else None
        pg.wait_for_timeout(300)
        try:
            pg.click('[data-doc=medical] >> visible=true', timeout=3000); pg.wait_for_timeout(600)
            if pg.is_visible('#form-dialog'):
                if pg.query_selector('#form-fields [name=days]'): pg.fill('#form-fields [name=days]', '2')
                pg.click('#form-submit'); pg.wait_for_timeout(1000)
            check(f'{tag}: certificate added without a prescription', 'certificate' in visible_text().lower())
            check(f'{tag}: approve enabled for certificate only', not pg.is_disabled('#btn-approve'))
        except Exception as e:
            check(f'{tag}: certificate flow', False, str(e)[:120])

        check(f'{tag}: no page errors', not errors, '; '.join(errors[:3]))
        b.close()

# Each size needs fresh demo data (consent answers are remembered): pass 'desktop' or 'phone' to run one.
which = sys.argv[2] if len(sys.argv) > 2 else 'both'
if which in ('desktop', 'both'): run(1440)
if which in ('phone', 'both'): run(390)
failed = [r for r in results if not r[1]]
print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
sys.exit(1 if failed else 0)
