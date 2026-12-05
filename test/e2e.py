# Browser test: two "phones" share a trip through the real sync server. Run: python3 test/e2e.py
import subprocess, time, sys, re, os, tempfile, json
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8791
BASE = f'http://127.0.0.1:{PORT}'
SHOTS = '/tmp/shots'
errors = []

srv = subprocess.Popen(['node', 'server/server.js', '--port', str(PORT), '--data', tempfile.mkdtemp(), '--static', 'public'], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
time.sleep(1)

def watch(page, name):
    page.on('pageerror', lambda e: errors.append(f'{name} pageerror: {e}'))
    page.on('console', lambda m: errors.append(f'{name} console.{m.type}: {m.text}') if m.type == 'error' else None)

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: errors.append('assert: ' + msg)

try:
    with sync_playwright() as p:
        br = p.chromium.launch()
        ctxA = br.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, accept_downloads=True)
        A = ctxA.new_page(); watch(A, 'A')
        A.goto(BASE + '/'); A.wait_for_selector('text=Plan your first trip')
        A.screenshot(path=f'{SHOTS}/01-home-empty.png')

        # new trip
        A.get_by_role('button', name='＋ New trip').click()
        A.get_by_placeholder('e.g. Odisha with family').fill('Odisha with family')
        A.get_by_role('button', name='Create trip').click()
        A.wait_for_selector('text=Nothing here yet')

        # add a stay in the guided (simple) flow
        A.get_by_role('button', name='＋ Add').click()
        A.get_by_role('button', name='🏨 Place to stay').or_(A.locator('.tile', has_text='Place to stay')).first.click()
        A.get_by_label('Where are you staying?').fill('Puri')
        A.get_by_role('button', name='Next').click()
        A.get_by_label('Check in').fill('2026-12-25'); A.get_by_label('Check out').fill('2026-12-28')
        check(A.get_by_label('Check out').input_value() == '2026-12-28', 'check out kept')
        A.get_by_role('button', name='Next').click()
        A.screenshot(path=f'{SHOTS}/02-stay-step3.png')
        A.get_by_role('button', name='Add to trip').click()
        A.wait_for_selector('.day:has-text("Puri")')
        check(A.locator('.day').count() == 4, f'4 day cards for 25..28 Dec (got {A.locator(".day").count()})')

        # validation: empty place blocks Next
        A.get_by_role('button', name='＋ Add').click(); A.locator('.tile', has_text='Flight').click()
        check(A.get_by_label('To').input_value() == 'Puri', 'journey "To" is pre-filled from the stay that starts that day')
        A.get_by_label('To').fill('')
        A.get_by_role('button', name='Next').click()
        check(A.locator('.errmsg').first.is_visible(), 'empty from/to shows a friendly error')
        A.get_by_label('From').fill('Bengaluru'); A.get_by_label('To').fill('Bhubaneswar')
        A.get_by_role('button', name='Next').click()
        A.get_by_label('Leaving on').fill('2026-12-25'); A.get_by_label('Leaving at').fill('06:30'); A.get_by_label('Arriving at').fill('08:45')
        A.get_by_role('button', name='Next').click()
        A.get_by_label('Flight number').fill('6E 512'); A.get_by_label('Booking reference').fill('ABC123')
        A.get_by_role('button', name='Booked').click()
        A.get_by_role('button', name='Add to trip').click()
        A.wait_for_selector('.item:has-text("Flight 6E 512")')
        check(A.locator('#day-2026-12-25 .item', has_text='6:30 am').count() == 1, 'flight shows 6:30 am on 25 Dec')
        A.screenshot(path=f'{SHOTS}/03-days.png')

        # train + bus + car through full mode quickly via quick plan
        A.get_by_role('button', name='＋ Add').click(); A.locator('.tile', has_text='Paste a list').click()
        A.get_by_label('Your list').fill('Train 12864: Bhubaneswar to Puri, 25 Dec 11am\nKonark 28 Dec - 30 Dec\nBus Konark to Puri 29 Dec 4pm\nDrive Puri to Chilika 27 Dec 10:15\nSomewhere nice')
        A.wait_for_selector('text=Here is what I understood')
        A.screenshot(path=f'{SHOTS}/04-quickplan.png')
        check(A.locator('.prev-row').count() == 5, f'5 preview rows (got {A.locator(".prev-row").count()})')
        A.locator('.prev-row input[type=date]').first.fill('2026-12-26')
        A.get_by_role('button', name=re.compile(r'Add \d+ to trip')).click()
        A.wait_for_selector('.item:has-text("Train 12864")')
        check(A.locator('.item.train').count() >= 1 and A.locator('.item.bus').count() >= 1 and A.locator('.item.car').count() >= 1, 'train, bus and car legs appear')

        # calendar tab
        A.get_by_role('tab', name=re.compile('Calendar')).click()
        A.wait_for_selector('.cal')
        A.screenshot(path=f'{SHOTS}/05-calendar.png')
        A.get_by_label(re.compile('Friday, 25 December')).click()
        A.wait_for_selector('.sheet')
        check(A.locator('.sheet .item').count() >= 3, 'day sheet lists items for 25 Dec')
        A.keyboard.press('Escape')

        # share tab: ICS download
        A.get_by_role('tab', name=re.compile('Share')).click()
        with A.expect_download() as dl:
            A.get_by_role('button', name='Download calendar file').click()
        path = dl.value.path(); ics = open(path).read()
        check(ics.startswith('BEGIN:VCALENDAR') and 'SUMMARY:✈️ Flight 6E 512: Bengaluru to Bhubaneswar' in ics.replace('\r\n ', ''), 'downloaded .ics contains the flight')
        check(ics.count('BEGIN:VEVENT') >= 6, f'ics has {ics.count("BEGIN:VEVENT")} events')

        # horizontal overflow check on every tab
        for t in ['Days', 'Calendar', 'List', 'Share']:
            A.get_by_role('tab', name=re.compile(t)).click()
            ov = A.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
            check(ov <= 0, f'no sideways scrolling on {t} tab ({ov})')

        # settings: create the group
        A.goto(BASE + '/#/settings')
        A.get_by_label('Sync server address').fill(BASE)
        A.get_by_role('button', name='Create a new family group').click()
        A.wait_for_selector('.codebox')
        code = re.sub(r'\s+', '-', A.locator('.codebox').inner_text().strip())
        check(re.fullmatch(r'([0-9A-Z]{4}-){7}[0-9A-Z]{4}', code) is not None, f'group code shown ({code[:9]}…)')
        A.screenshot(path=f'{SHOTS}/06-code.png')
        A.keyboard.press('Escape')

        # second phone joins with the invite link
        ctxB = br.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
        B = ctxB.new_page(); watch(B, 'B')
        B.goto(f'{BASE}/#/join/{code}?s={BASE}')
        B.wait_for_selector('text=Already have a code?')
        check(B.get_by_label('Group code').input_value().replace('-', '') == code.replace('-', ''), 'join link prefills the code')
        B.get_by_role('button', name='Join with this code').click()
        B.wait_for_selector('text=Up to date')
        B.goto(BASE + '/#/'); B.wait_for_selector('text=Odisha with family')
        B.get_by_text('Odisha with family').first.click()
        B.wait_for_selector('.day:has-text("Puri")')
        check(B.locator('.item:has-text("Flight 6E 512")').count() == 1, 'phone B sees the flight made on phone A')
        B.screenshot(path=f'{SHOTS}/07-phone-b.png')

        # B edits, A receives
        B.locator('.item:has-text("Flight 6E 512")').click()
        B.get_by_label('Flight number').or_(B.get_by_label('From')).first.wait_for()
        B.get_by_role('button', name='Next').click(); B.get_by_label('Leaving at').fill('07:15'); B.get_by_role('button', name='Next').click()
        B.get_by_role('button', name='Save changes').click()
        B.wait_for_selector('.item:has-text("7:15 am")')
        time.sleep(1.2)
        A.goto(BASE + '/#/'); A.get_by_text('Odisha with family').first.click()
        A.get_by_role('tab', name=re.compile('Days')).click()
        A.evaluate('window.__rp.ctx.sync.syncNow()'); time.sleep(1)
        A.wait_for_selector('.item:has-text("7:15 am")', timeout=8000)
        check(True, 'phone A receives the edit made on B')

        # offline: shell loads from cache, data present
        A.reload(); A.wait_for_selector('.day')
        time.sleep(1)
        regs = A.evaluate('navigator.serviceWorker.getRegistrations().then(r => r.length)')
        check(regs == 1, 'service worker registered')
        A.evaluate('navigator.serviceWorker.ready.then(() => true)'); time.sleep(1)
        ctxA.set_offline(True)
        A.reload(); A.wait_for_selector('.day', timeout=8000)
        check(A.locator('.item:has-text("Flight 6E 512")').count() == 1, 'app and trips load with no network')
        ctxA.set_offline(False)

        # full mode shows more fields on one page
        A.goto(BASE + '/#/settings'); A.get_by_role('button', name=re.compile('^Full')).click()
        A.goto(BASE + '/#/'); A.get_by_text('Odisha with family').first.click()
        A.get_by_role('button', name='＋ Add').click(); A.locator('.tile', has_text='Train').click()
        check(A.get_by_label('Leaving at').count() == 1 and A.get_by_label('Train number').count() == 1 and A.get_by_label('Departure time zone').count() == 1, 'full mode shows all train fields on one page')
        A.screenshot(path=f'{SHOTS}/08-full-form.png')
        A.keyboard.press('Escape')

        # XSS: a place called an HTML tag stays text
        A.evaluate("window.__rp.store.create('stay',{tripId:Object.keys(window.__rp.store.state.ents).find(k=>window.__rp.store.state.ents[k].type==='trip'),place:'<img src=x onerror=window.__pwned=1>',startDate:'2026-12-26',endDate:'2026-12-26',status:'planned'})")
        time.sleep(0.5)
        check(A.evaluate('window.__pwned') is None, 'HTML in a place name is shown as text, never run')
        # a broken invite link must not break the app
        A.goto(BASE + '/#/join/ABCD?s=x')
        A.wait_for_selector('.toast:has-text("already sharing")')
        check(True, 'invite link on a phone that is already in a group explains why nothing happened')
        A.evaluate('window.__rp.ctx.sync.disconnect()'); A.goto(BASE + '/#/join/not-a-real-code?s=javascript:alert(1)')
        A.wait_for_selector('text=Already have a code?')
        A.get_by_role('button', name='Join with this code').click()
        A.wait_for_selector('.errmsg:has-text("code")')
        check(True, 'broken invite link shows a friendly error instead of crashing')
        br.close()
finally:
    srv.terminate()

errs = [e for e in errors if 'favicon' not in e and 'ERR_INTERNET_DISCONNECTED' not in e]
print('\nERRORS:' if errs else '\nNo errors.')
for e in errs: print(' -', e)
sys.exit(1 if errs else 0)
