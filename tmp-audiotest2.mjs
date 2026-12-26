import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', e => console.log('PAGEERROR', e.message));
page.on('console', m => { if (m.type()==='error') console.log('CONSOLE_ERR', m.text().slice(0,300)); });
await page.goto('http://127.0.0.1:12000/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.screenshot({ path: '/tmp/landing.png' });
const st = await page.evaluate(() => {
  const start = document.querySelector('#startScreen');
  return { startHidden: start?.hidden, startClass: start?.className, body: document.body.className, mode: window.HITSTER?.state?.mode, cur: window.HITSTER?.state?.current?.title };
});
console.log('STATE', JSON.stringify(st));
const btns = await page.evaluate(() => [...document.querySelectorAll('button,[data-mode]')].map(b => ({t:(b.textContent||'').trim().slice(0,40), id:b.id, m:b.dataset.mode, vis: !!(b.offsetWidth||b.offsetHeight)})).filter(b=>b.vis).slice(0,30));
console.log('BTNS', JSON.stringify(btns, null, 0));
await browser.close();
