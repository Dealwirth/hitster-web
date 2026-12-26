import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
page.on('console', m => console.log('CONSOLE', m.type(), m.text().slice(0,300)));
page.on('pageerror', e => console.log('PAGEERROR', e.message));
page.on('requestfailed', r => console.log('REQFAIL', r.url().slice(0,120), r.failure()?.errorText));
page.on('response', r => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url().slice(0,140)); });
await page.goto('http://127.0.0.1:12000/?play=1', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const info = await page.evaluate(() => ({
  ready: window.HITSTER?.ready,
  cur: window.HITSTER?.state?.current ? {t: window.HITSTER.state.current.title, s: window.HITSTER.state.current.streamUrl, p: window.HITSTER.state.current.previewUrl} : null,
  n: window.HITSTER?.state?.songs?.length,
  audioSrc: document.querySelector('#audio')?.getAttribute('src'),
}));
console.log('INFO', JSON.stringify(info));
// click play
await page.click('#playBtn').catch(e=>console.log('click err', e.message));
await page.waitForTimeout(4000);
const after = await page.evaluate(() => {
  const a = document.querySelector('#audio');
  return { src: a?.getAttribute('src'), paused: a?.paused, ct: a?.currentTime, dur: a?.duration, err: a?.error?.code, errMsg: a?.error?.message, readyState: a?.readyState, networkState: a?.networkState, playing: window.HITSTER?.state?.playing, sub: document.querySelector('#frontSub')?.textContent };
});
console.log('AFTER', JSON.stringify(after));
await browser.close();
