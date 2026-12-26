// node scripts/ui-check.js, after `npx expo export --platform web`.
// Imports a made-up trip with long names (scripts/ui-check/sample.trip.json) into the web
// build, opens each trip screen, saves a full-length screenshot of it to the output folder
// and fails when text spills out of the pill or card that holds it (the "Bookings" label
// wider than its tab, a title past its chip). Cut-off lines (…) and small tap targets are
// listed, not failed. It needs Playwright (in the cloud sessions: NODE_PATH=/opt/node-tools/node_modules).
const http = require('http'), fs = require('fs'), path = require('path');
const root = process.argv[2] ?? 'dist', out = process.argv[3] ?? 'dist/ui-check', file = path.join(__dirname, 'ui-check', 'sample.trip.json');
fs.mkdirSync(out, { recursive: true });
const srv = http.createServer((req, res) => { let p = path.join(root, decodeURIComponent(req.url.split('?')[0])); if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(root, 'index.html'); const ext = path.extname(p); res.setHeader('Content-Type', ext === '.js' ? 'application/javascript' : ext === '.html' ? 'text/html' : ext === '.css' ? 'text/css' : ext === '.wasm' ? 'application/wasm' : ext === '.ttf' ? 'font/ttf' : 'application/octet-stream'); fs.createReadStream(p).pipe(res); }).listen(8790);
const B = 'http://localhost:8790';
const LINT = () => {
  const bg = (el) => { const s = getComputedStyle(el); const c = s.backgroundColor; return c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'; };
  const vis = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight * 20;
  const out = { spill: [], cut: [], small: [] };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode()) {
    const t = walker.currentNode; const txt = t.textContent.trim(); if (!txt) continue;
    const el = t.parentElement; if (!el || seen.has(el) || el.closest('[aria-hidden=true]')) continue; seen.add(el);
    const range = document.createRange(); range.selectNodeContents(t); const r = range.getBoundingClientRect(); if (!vis(r)) continue;
    // the nearest ancestor with a fill: the text must sit inside it
    // What of the text is actually painted: cut to every box on the way up that hides its overflow (a truncated line clips itself).
    let vr = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    const clipTo = (n) => { const o = getComputedStyle(n); if (o.overflow !== 'visible' || o.webkitLineClamp !== 'none' && o.webkitLineClamp) { const q = n.getBoundingClientRect(); vr = { left: Math.max(vr.left, q.left), right: Math.min(vr.right, q.right), top: Math.max(vr.top, q.top), bottom: Math.min(vr.bottom, q.bottom) }; } };
    clipTo(el);
    let a = el, scroller = false; while (a && a !== document.body && !bg(a)) { const o = getComputedStyle(a); if (/(auto|scroll)/.test(o.overflowX + o.overflowY)) scroller = true; if (a !== el) clipTo(a); a = a.parentElement; }
    // Wider than the element it sits in (a tab, a chip): the word runs past the shape drawn behind it.
    let flagged = false;
    { let n = el.parentElement, depth = 0; while (n && n !== document.body && depth < 3) { const o = getComputedStyle(n); if (/(auto|scroll)/.test(o.overflowX)) break; const q = n.getBoundingClientRect(); const over = Math.max(q.left - vr.left, vr.right - q.right); if (q.width > 0 && q.width < 160 && over > 1.5) { out.spill.push({ text: txt.slice(0, 40), by: Math.round(over), box: `${Math.round(q.width)}x${Math.round(q.height)}`, inside: true }); flagged = true; break; } n = n.parentElement; depth++; } }
    if (!flagged && a && a !== document.body && !scroller) { const b = a.getBoundingClientRect();
      const q = vr; const inter = !(q.right < b.left || q.left > b.right || q.bottom < b.top || q.top > b.bottom);
      const dx = Math.max(b.left - q.left, q.right - b.right), dy = Math.max(b.top - q.top, q.bottom - b.bottom);
      // Partly outside its own filled box: a pill or card too small for its words (clipped when the box hides overflow).
      if (inter && b.height < 2400 && (dx > 1.5 || dy > 1.5)) out.spill.push({ text: txt.slice(0, 40), by: Math.round(Math.max(dx, dy)), box: `${Math.round(b.width)}x${Math.round(b.height)}`, clipped: getComputedStyle(a).overflow !== 'visible', y: Math.round(q.top) }); }
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow === 'ellipsis') out.cut.push(txt.slice(0, 50));
  }
  for (const el of document.querySelectorAll('[role=button],[role=tab],[role=checkbox],a,button')) {
    const r = el.getBoundingClientRect(); if (!vis(r)) continue;
    if (r.width < 32 || r.height < 32) out.small.push(`${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return out;
};
(async () => {
  const { chromium } = require('playwright'); const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 390, height: 3000 }, colorScheme: 'dark' });
  const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(B + '/module/travel/import'); await pg.waitForTimeout(4000);
  const [fc] = await Promise.all([pg.waitForEvent('filechooser'), pg.getByText('Pick the file').click()]);
  await fc.setFiles(file); await pg.waitForTimeout(1500);
  await pg.getByText(/^Import (?!a trip)/).last().click(); await pg.waitForTimeout(4000);
  await pg.getByText('Open the trip').click(); await pg.waitForTimeout(5000);
  const trip = pg.url().split('/').pop().split('?')[0];
  const ids = await pg.evaluate(() => null);
  const report = {};
  const shot = async (name) => { await pg.waitForTimeout(1600); await pg.screenshot({ path: path.join(out, name + '.png'), fullPage: true }); report[name] = await pg.evaluate(LINT); };
  const tab = async (n) => { try { await pg.getByRole('tab', { name: n, exact: true }).last().click({ timeout: 4000 }); } catch (e) { console.log('no tab', n); } };
  await shot('Overview');
  await tab('Plan'); await shot('Route');
  await tab('Days').catch(() => {}); await shot('Calendar');
  await tab('Map').catch(() => {}); await shot('Map');
  await tab('Line'); await tab('Bookings'); await shot('Bookings');
  await tab('Money'); await shot('Money');
  await tab('Settle up').catch(() => {}); await shot('Settle');
  await tab('Prep'); await shot('Todo');
  await tab('Packing').catch(() => {}); await shot('Pack');
  await tab('Docs').catch(() => {}); await shot('Docs');
  const go = async (u, name) => { await pg.goto(B + u); await pg.waitForTimeout(3500); await shot(name); };
  await go(`/module/travel/day?trip=${trip}&day=2027-03-13`, 'Day');
  await go(`/module/travel/day?trip=${trip}&day=2027-03-16&tab=travel`, 'DayTravel');
  await go(`/module/travel/day?trip=${trip}&day=2027-03-16&tab=stay`, 'Stay');
  await go(`/module/travel/copilot?trip=${trip}`, 'Copilot');
  await go('/module/travel/copilot?trip=new', 'CopilotNew');
  await go(`/module/travel/search?trip=${trip}`, 'Search');
  await go(`/module/travel/spend?trip=${trip}`, 'AddExpense');
  // Several paid: each one's part, typed.
  try {
    await pg.getByLabel('Amount', { exact: true }).last().fill('1600');
    await pg.getByRole('button', { name: /^Paid by: / }).last().click(); await pg.getByLabel('Several people paid').last().click();
    await pg.getByLabel('You paid', { exact: true }).last().fill('1000');
    await shot('AddExpenseSeveral');
  } catch (e) { console.log('no several', e.message.split('\n')[0]); }
  await go(`/module/travel/spends?trip=${trip}`, 'Spends');
  await go(`/module/travel/payback?trip=${trip}`, 'Payback');
  await go(`/module/travel/viewonly?trip=${trip}`, 'ViewOnly');
  await go(`/module/travel/index`, 'Travel');
  fs.writeFileSync(path.join(out, 'lint.json'), JSON.stringify({ errs, report }, null, 1));
  await b.close(); srv.close();
  let bad = 0;
  for (const [screen, r] of Object.entries(report)) {
    for (const x of r.spill) { bad++; console.log(`SPILL  ${screen}: "${x.text}" is ${x.by}px outside its ${x.box} box`); }
    if (r.cut.length) console.log(`cut    ${screen}: ${r.cut.length} line(s) end in …`);
  }
  for (const e of errs) { bad++; console.log(`ERROR  ${e}`); }
  console.log(bad ? `ui:check: ${bad} problem(s); screenshots in ${out}` : `ui:check: no spills on ${Object.keys(report).length} screens; screenshots in ${out}`);
  process.exit(bad ? 1 : 0);
})();
