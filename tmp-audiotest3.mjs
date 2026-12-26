import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message));
page.on('console', m => { if (['error','warning'].includes(m.type())) console.log('CONSOLE', m.type(), m.text().slice(0,400)); });
await page.goto('http://127.0.0.1:12000/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.click('text=Freies Spiel');
await page.waitForTimeout(800);
await page.click('#playBtn');
for (let i=0;i<6;i++) {
  await page.waitForTimeout(1000);
  const a = await page.evaluate(() => { const x=document.querySelector('#audio'); return {src:x?.getAttribute('src'),paused:x?.paused,ct:+(x?.currentTime||0).toFixed(2),dur:x?.duration,err:x?.error?.code,rs:x?.readyState,ns:x?.networkState,sub:document.querySelector('#frontSub')?.textContent, playing: window.HITSTER?.state?.playing}; });
  console.log(i, JSON.stringify(a));
}
await browser.close();
