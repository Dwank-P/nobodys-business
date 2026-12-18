"""Captures what each WoWSims Forever sim page sends to the sim when you press Simulate, for the page's default setup
and for each of its preset builds (e.g. Affliction, Destruction). The raid gear sims start from these ready-built
requests (rotation, buffs, consumables, encounter) and swap in each player's own gear and talents.

Run against a wowsimforever server of the release the site uses, then decode with scripts/decode-sim-requests.js:
  python3 scripts/capture-sim-requests.py http://localhost:3333 /tmp/simcaps
"""
import json, os, re, sys
from playwright.sync_api import sync_playwright

PAGES = ['warrior/dps', 'warrior/protection', 'paladin/holy', 'paladin/protection', 'paladin/retribution', 'hunter/dps',
         'rogue/dps', 'priest/dps', 'priest/healer', 'shaman/elemental', 'shaman/enhancement', 'shaman/restoration',
         'mage/dps', 'warlock/dps', 'druid/balance', 'druid/feralbear', 'druid/feralcat', 'druid/restoration']
base = (sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:3333').rstrip('/')
out = sys.argv[2] if len(sys.argv) > 2 else '/tmp/simcaps'
os.makedirs(out, exist_ok=True)
slug = lambda s: re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')

def capture(ctx, page, preset=None):
    pg = ctx.new_page(); got = {}
    def onreq(r):
        if r.method == 'POST' and '/raidSim' in r.url and 'body' not in got: got['body'] = r.post_data_buffer
    ctx.on('request', onreq)
    pg.goto(f'{base}/forever/{page}/')
    try:
        pg.wait_for_function("[...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Simulate')", timeout=20000)
    except Exception:
        pg.close(); ctx.remove_listener('request', onreq)
        return None, []  # a gear planner page (no simulator for this spec yet)
    pg.wait_for_timeout(1500)
    # preset builds: the buttons right after the "Preset Configurations" button, up to the first repeat
    presets = pg.evaluate("""(() => { const all = [...document.querySelectorAll('button')]; const i = all.findIndex(b => b.innerText.trim() === 'Preset Configurations');
      if (i < 0) return []; const out = []; for (const b of all.slice(i + 1)) { const t = b.innerText.trim(); if (!t) continue; if (out.includes(t)) break; out.push(t); } return out; })()""")
    # the first-visit tour sits over the page and swallows clicks
    pg.evaluate("[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Skip tour')?.click()")
    pg.wait_for_timeout(300)
    if preset:
        xy = pg.evaluate("""(name) => { const all = [...document.querySelectorAll('button')]; const i = all.findIndex(b => b.innerText.trim() === 'Preset Configurations');
          const b = all.slice(i + 1).find(x => x.innerText.trim() === name); if (!b) return null; b.scrollIntoView({ block: 'center' });
          const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }""", preset)
        if xy: pg.mouse.click(*xy)
        pg.wait_for_timeout(1500)
    pg.evaluate("[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Simulate').click()")
    for _ in range(40):
        if 'body' in got: break
        pg.wait_for_timeout(250)
    ctx.remove_listener('request', onreq)
    pg.close()
    return got.get('body'), presets

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 1400, 'height': 1000})
    index = {}
    for page in PAGES:
        body, presets = capture(ctx, page)
        name = page.replace('/', '_')
        if body: open(os.path.join(out, f'{name}.bin'), 'wb').write(body)
        index[page] = {'default': f'{name}.bin' if body else None, 'presets': {}}
        print('page', page, len(body or b''), presets)
        for pr in presets:
            body, _ = capture(ctx, page, pr)
            if body:
                fn = f'{name}__{slug(pr)}.bin'; open(os.path.join(out, fn), 'wb').write(body); index[page]['presets'][pr] = fn
    json.dump(index, open(os.path.join(out, 'index.json'), 'w'), indent=1)
    b.close()
