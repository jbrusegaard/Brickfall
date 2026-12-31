/**
 * BRICKFALL — lead E2E smoke + gameplay harness.
 * Usage: node tests/e2e.mjs   (auto-starts Vite dev server if BASE_URL is not reachable)
 * Env: BASE_URL (default http://127.0.0.1:5173), CHROME_PATH, HEADLESS=0
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CHROME =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = path.resolve('screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
let browser = null;
let server = null;

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function reachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await reachable(BASE_URL)) return;
  console.log('[e2e] starting dev server…');
  server = spawn('npm', ['run', 'dev'], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  let logs = '';
  server.stdout.on('data', (d) => (logs += d.toString()));
  server.stderr.on('data', (d) => (logs += d.toString()));
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (await reachable(BASE_URL)) return;
    await sleep(500);
  }
  throw new Error(`dev server did not start. Logs:\n${logs.slice(-2000)}`);
}

async function shot(page, name) {
  const file = path.join(SHOTS, name);
  await page.screenshot({ path: file });
  return file;
}

async function state(page) {
  return page.evaluate(() => window.__BRICKFALL__?.getState() ?? null);
}

async function waitScreen(page, screen, timeout = 15000) {
  await page.waitForFunction(
    (s) => window.__BRICKFALL__?.getState().screen === s,
    screen,
    { timeout },
  );
}

async function holdKey(page, key, ms) {
  await page.keyboard.down(key);
  await sleep(ms);
  await page.keyboard.up(key);
  await sleep(120);
}

async function main() {
  await ensureServer();
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: process.env.HEADLESS !== '0',
    args: [
      '--use-angle=metal',
      '--ignore-gpu-blocklist',
      '--enable-webgl',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => {
      const api = window.__BRICKFALL__;
      if (!api) return false;
      const s = api.getState();
      return s.ready === true && s.screen === 'title';
    },
    null,
    { timeout: 120000 },
  );
  await sleep(900);
  await shot(page, '01-title.png');
  const titleText = await page.locator('#screen-title').innerText().catch(() => '');
  record('title screen rendered', titleText.includes('BRICKFALL'), titleText.slice(0, 60).replace(/\n/g, ' '));
  record('canvas present', await page.locator('#game-canvas').count() === 1);

  // Start
  await page.locator('#btn-start').click();
  await waitScreen(page, 'playing');
  await sleep(900);
  await shot(page, '02-playing-start.png');
  let st = await state(page);
  record('start enters playing state', st.screen === 'playing', `hp=${st.playerSnapshot?.hp} pointerLocked=${st.pointerLocked}`);
  record('three weapons initialised', st.playerSnapshot?.weapons?.length === 3);

  // Movement
  await page.evaluate(() => window.__BRICKFALL__.teleport(2.5, 0, 29.0, 0));
  await sleep(400);
  const beforeMove = (await state(page)).playerSnapshot.position;
  await holdKey(page, 'w', 900);
  const afterMove = (await state(page)).playerSnapshot.position;
  const moved = Math.hypot(afterMove.x - beforeMove.x, afterMove.z - beforeMove.z);
  record('WASD moves the player', moved > 1.2, `moved ${moved.toFixed(2)}m`);
  record('camera follows player', (await state(page)).camera.y > 1.0);

  // Enter The Meridian via the south doorway (scan facade chunks for the gap).
  const door = await page.evaluate(() => {
    const api = window.__BRICKFALL__;
    const chunks = api.getChunks(0);
    const south = chunks.filter(
      (c) =>
        c.center.z > 8.5 &&
        c.center.z < 9.3 &&
        c.center.y < 2.7 &&
        c.size[1] > 0.4 &&
        (c.kind === 'facade' || c.kind === 'trim'),
    );
    const halfW = 18;
    const intervals = south
      .filter((c) => c.size[0] < 4.5)
      .map((c) => [c.center.x - c.size[0] / 2, c.center.x + c.size[0] / 2])
      .sort((a, b) => a[0] - b[0]);
    let cursor = -halfW;
    let best = { a: 0, b: 0, w: 0 };
    for (const [a, b] of intervals) {
      if (a > cursor) {
        const w = a - cursor;
        if (w > best.w) best = { a: cursor, b: a, w };
      }
      cursor = Math.max(cursor, b);
    }
    if (halfW - cursor > best.w) best = { a: cursor, b: halfW, w: halfW - cursor };
    return { gapCenter: (best.a + best.b) / 2, gapWidth: best.w, facadeChunks: south.length };
  });
  console.log('[e2e] Meridian south gap:', door);
  const doorX = door.gapWidth > 1.5 ? door.gapCenter : 0;
  await page.evaluate((x) => window.__BRICKFALL__.teleport(x, 0, 11.0, 0), doorX);
  await sleep(350);
  await holdKey(page, 'w', 1400);
  st = await state(page);
  record(
    'player enters The Meridian lobby',
    st.playerSnapshot?.insideBuildingId === 0,
    `inside=${st.playerSnapshot?.insideBuildingId} pos=(${st.playerSnapshot?.position.x.toFixed(1)}, ${st.playerSnapshot?.position.z.toFixed(1)}) gap=${door.gapWidth.toFixed(2)}m`,
  );
  await shot(page, '03-interior.png');

  // Fire the rifle (requires pointer lock for mouse-look; mouse down should still fire if locked).
  await page.evaluate(() => window.__BRICKFALL__.teleport(0, 0, 23.0, 0));
  await sleep(500);
  const locked = await page.evaluate(() => {
    const c = document.getElementById('game-canvas');
    if (document.pointerLockElement) return true;
    c?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return !!document.pointerLockElement;
  });
  await sleep(400);
  await page.keyboard.press('2');
  await sleep(250);
  await page.mouse.move(720, 430);
  await page.mouse.down();
  await sleep(650);
  await page.mouse.up();
  await sleep(250);
  st = await state(page);
  record('weapon fires', st.shotsFired > 0, `shots=${st.shotsFired} locked=${locked || st.pointerLocked}`);
  record('rifle is selected', st.playerSnapshot?.activeWeapon === 'rifle');

  // Rocket / explosion collapse via debug API to validate the destruction pipeline.
  await page.evaluate(() => window.__BRICKFALL__.teleport(0, 0, 24.0, 0));
  await sleep(300);
  const beforeChaos = (await state(page)).chaos;
  await page.evaluate(() => {
    const api = window.__BRICKFALL__;
    const meridian = api.getBuildings().find((b) => b.id === 0);
    api.explode(meridian.center[0] - 12, 1.2, meridian.center[1] + 10, 10.5, 800, 20);
  });
  await sleep(1200);
  await shot(page, '04-explosion.png');
  await sleep(1800);
  st = await state(page);
  record('explosion damages structure', st.chunksDestroyed + st.chunksDetached > 0, `destroyed=${st.chunksDestroyed} detached=${st.chunksDetached}`);
  record('explosion awards chaos', st.chaos > beforeChaos, `${beforeChaos} -> ${st.chaos}`);

  // Level The Meridian through the debug nuke to verify collapse + objectives + scoring.
  await page.evaluate(() => window.__BRICKFALL__.teleport(0, 0, 28.0, 0));
  await page.evaluate(() => window.__BRICKFALL__.collapseBuilding(0));
  await sleep(700);
  await shot(page, '05-collapse.png');
  await sleep(3800);
  st = await state(page);
  const meridian = st.buildingStatuses.find((b) => b.buildingId === 0);
  record('Meridian collapses and levels', meridian?.leveled === true && meridian?.damage >= 0.62, `damage=${meridian?.damage?.toFixed?.(2)} leveled=${meridian?.leveled}`);
  record('collapse registered in objectives', st.objectives.some((o) => o.id === 'first-collapse' && o.completed), st.objectives.map((o) => `${o.id}:${o.completed}`).join(' '));
  record('landmark objective completes', st.objectives.some((o) => o.id === 'level-meridian' && o.completed));
  const collateral = st.buildingStatuses.filter((b) => b.buildingId !== 0 && b.damage > 0);
  record(
    'other buildings untouched by Meridian collapse',
    collateral.length === 0,
    collateral.map((b) => `${b.name}:${b.damage.toFixed(2)}`).join(', '),
  );
  await shot(page, '06-rubble.png');

  // Vehicle steal + drive + exit
  await page.evaluate(() => window.__BRICKFALL__.teleport(6.2, 0, 34.6, -Math.PI / 2));
  await sleep(500);
  st = await state(page);
  record('vehicle prompt appears near starting car', !!st.playerSnapshot?.prompt, JSON.stringify(st.playerSnapshot?.prompt));
  await page.keyboard.press('e');
  await sleep(600);
  st = await state(page);
  record('E enters the starting car', st.playerSnapshot?.mode === 'vehicle', `mode=${st.playerSnapshot?.mode} vehicleId=${st.playerSnapshot?.vehicleId}`);
  const carPosBefore = await page.evaluate(() => {
    const s = window.__BRICKFALL__.getState();
    const id = s.playerSnapshot?.vehicleId;
    return s.vehicles.vehicles.find((v) => v.id === id)?.position ?? null;
  });
  await page.keyboard.down('w');
  await sleep(1900);
  await shot(page, '07-driving.png');
  await page.keyboard.up('w');
  await sleep(200);
  st = await state(page);
  const snapAfterDrive = await page.evaluate(() => window.__BRICKFALL__.getSnapshot());
  const carPosAfter = await page.evaluate(() => {
    const s = window.__BRICKFALL__.getState();
    const id = s.playerSnapshot?.vehicleId;
    return s.vehicles.vehicles.find((v) => v.id === id)?.position ?? null;
  });
  const driveDist =
    carPosBefore && carPosAfter
      ? Math.hypot(carPosAfter.x - carPosBefore.x, carPosAfter.z - carPosBefore.z)
      : 0;
  const speedKmh = snapAfterDrive.vehicle?.speedKmh ?? 0;
  record('car accelerates and moves', speedKmh > 8 || driveDist > 2, `speed=${speedKmh.toFixed(1)} km/h dist=${driveDist.toFixed(1)}m`);
  record('HUD speedometer active', snapAfterDrive.vehicle !== null && snapAfterDrive.inVehicle === true);
  await page.keyboard.press('e');
  await sleep(700);
  st = await state(page);
  record('E exits the car', st.playerSnapshot?.mode === 'foot', `mode=${st.playerSnapshot?.mode}`);

  // Pause / resume + settings buttons (clickable when pointer lock is released)
  await page.keyboard.press('p');
  await sleep(500);
  await waitScreen(page, 'paused');
  record('P pauses the game', true);
  await shot(page, '08-paused.png');
  const audioBefore = (await state(page)).audioEnabled;
  await page.locator('#btn-audio').click();
  await sleep(250);
  const audioAfter = (await state(page)).audioEnabled;
  record('audio toggle works', audioAfter === !audioBefore, `${audioBefore} -> ${audioAfter}`);
  await page.locator('#btn-audio').click();
  await sleep(200);
  await page.locator('#btn-music').click();
  await sleep(250);
  const musicAfter = (await state(page)).musicEnabled;
  record('music toggle works', musicAfter === false, `music=${musicAfter}`);
  await page.locator('#btn-music').click();
  await page.locator('#btn-resume').click();
  await waitScreen(page, 'playing');
  await sleep(400);
  record('Resume button returns to play', true);

  // Death + respawn
  await page.evaluate(() => window.__BRICKFALL__.teleport(0, 0, 44.0, 0));
  await sleep(500);
  await page.evaluate(() => {
    const api = window.__BRICKFALL__;
    const p = api.getState().playerSnapshot.position;
    api.explode(p.x, p.y + 0.8, p.z, 8, 9999, 8);
  });
  await sleep(1600);
  await waitScreen(page, 'dead');
  await shot(page, '09-dead.png');
  record('lethal blast triggers death screen', true);
  await page.locator('#btn-respawn').click();
  await waitScreen(page, 'playing');
  await sleep(800);
  st = await state(page);
  record('respawn restores player', st.playerSnapshot?.hp > 0 && st.screen === 'playing', `hp=${st.playerSnapshot?.hp}`);

  // 1280x800 layout sanity
  await page.setViewportSize({ width: 1280, height: 800 });
  await sleep(600);
  await shot(page, '10-hud-1280.png');
  const overflow = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
    sh: document.documentElement.scrollHeight,
    ch: document.documentElement.clientHeight,
  }));
  record('no page overflow at 1280x800', overflow.sw <= overflow.cw + 1 && overflow.sh <= overflow.ch + 1, JSON.stringify(overflow));

  const perf = await page.evaluate(() => window.__BRICKFALL__.getPerformance());
  console.log('[e2e] perf:', perf);
  record(
    'renderer is producing frames',
    perf.fps > 20 && perf.sceneCalls > 5 && perf.sceneTriangles > 1000,
    `fps=${perf.fps.toFixed(1)} sceneCalls=${perf.sceneCalls} sceneTris=${perf.sceneTriangles} chunks=${perf.chunks}`,
  );

  const finalState = await state(page);
  console.log(
    '[e2e] summary:',
    JSON.stringify({
      chaos: finalState.chaos,
      collapses: finalState.collapseCount,
      leveled: finalState.leveledBuildings,
      chunksDestroyed: finalState.chunksDestroyed,
      chunksDetached: finalState.chunksDetached,
      objectives: finalState.objectives.map((o) => `${o.id}:${o.completed}`),
    }),
  );
  record('no console/page errors', errors.length === 0, errors.slice(0, 6).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[e2e] ${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join(', '));
  }
  await browser.close();
  browser = null;
  if (server) server.kill('SIGTERM');
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (err) => {
  console.error('[e2e] fatal:', err);
  try {
    if (browser) {
      const pages = browser.contexts().flatMap((c) => c.pages());
      if (pages[0]) {
        await pages[0].screenshot({ path: path.join(SHOTS, 'failure.png') }).catch(() => {});
      }
      await browser.close();
    }
  } catch {}
  if (server) server.kill('SIGTERM');
  process.exit(1);
});
