/**
 * BRICKFALL independent QA harness.
 *
 * Usage: node tests/qa/qa.mjs
 * Env: BASE_URL (default http://127.0.0.1:5173), CHROME_PATH, HEADLESS=0
 *
 * The dev server must already be running. This script never starts Vite and does
 * not modify production files. It writes screenshots/qa/qa-results.json and PNGs.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = path.join(ROOT, 'screenshots', 'qa');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const evidence = { screenshots: [], performance: [], notes: [] };
const consoleErrors = [];
const pageErrors = [];
let browser = null;
let page = null;
let lastFireHitMarker = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

function record(name, ok, detail = {}) {
  const item = { name, ok: Boolean(ok), detail };
  results.push(item);
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${name}${Object.keys(detail).length ? ` — ${JSON.stringify(detail)}` : ''}`);
}

function info(name, detail = {}) {
  results.push({ name, ok: null, detail });
  console.log(`INFO  ${name} — ${JSON.stringify(detail)}`);
}

async function shot(name) {
  const file = path.join(SHOTS, name);
  await page.screenshot({ path: file });
  const relative = `screenshots/qa/${name}`;
  evidence.screenshots.push(relative);
  console.log(`SHOT  ${relative}`);
  return relative;
}

async function state() {
  let value = await page.evaluate(() => window.__BRICKFALL__?.getState() ?? null);
  if (!value) {
    await sleep(250);
    value = await page.evaluate(() => window.__BRICKFALL__?.getState() ?? null);
  }
  return value;
}

async function snapshot() {
  return page.evaluate(() => window.__BRICKFALL__?.getSnapshot() ?? null);
}

async function waitScreen(screen, timeout = 20000) {
  await page.waitForFunction(
    (expected) => window.__BRICKFALL__?.getState().screen === expected,
    screen,
    { timeout },
  );
}

async function waitReady() {
  await page.waitForFunction(
    () => {
      const api = window.__BRICKFALL__;
      return api?.getState().ready === true && api.getState().screen === 'title';
    },
    null,
    { timeout: 120000 },
  );
}

async function startFromTitle() {
  await page.locator('#btn-start').click();
  await waitScreen('playing');
  await sleep(500);
}

async function resetToPlaying() {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitReady();
  await startFromTitle();
}

async function teleport(x, y, z, yaw = 0) {
  await page.waitForFunction(() => window.__BRICKFALL__?.getState().ready === true, null, { timeout: 120000 }).catch(() => {});
  await page.evaluate(([px, py, pz, pyaw]) => {
    window.__BRICKFALL__.teleport(px, py, pz, pyaw);
  }, [x, y, z, yaw]);
  await sleep(250);
}

async function advance(seconds) {
  await page.evaluate((secondsToAdvance) => window.__BRICKFALL__.advance(secondsToAdvance), seconds);
  await sleep(150);
}

async function holdKey(key, ms) {
  await page.keyboard.down(key);
  await sleep(ms);
  await page.keyboard.up(key);
  await sleep(150);
}

async function ensurePointerLock() {
  let locked = await page.evaluate(() => Boolean(document.pointerLockElement));
  if (!locked) {
    const focusHint = page.locator('#focus-hint');
    if (await focusHint.isVisible().catch(() => false)) await focusHint.click();
    else await page.mouse.click(720, 450);
    await sleep(300);
    locked = await page.evaluate(() => Boolean(document.pointerLockElement));
  }
  return locked;
}

async function fire(ms = 100) {
  await ensurePointerLock();
  lastFireHitMarker = false;
  await page.mouse.down();
  const started = Date.now();
  while (Date.now() - started < ms) {
    await sleep(50);
    const hud = await snapshot();
    if (hud?.crosshair?.hitMarker === true) lastFireHitMarker = true;
  }
  await page.mouse.up();
  await sleep(250);
}

async function setPitch(targetPitch) {
  const current = await state();
  const sensitivity = current?.sensitivity ?? 1;
  const movementY = -(targetPitch - (current?.playerSnapshot?.pitch ?? 0)) / (0.0022 * sensitivity);
  await page.evaluate((deltaY) => {
    const event = new MouseEvent('mousemove', { bubbles: true });
    Object.defineProperty(event, 'movementY', { value: deltaY });
    document.dispatchEvent(event);
  }, movementY);
  await sleep(120);
  return page.evaluate(() => window.__BRICKFALL__.getState().playerSnapshot.pitch);
}

async function activeCar(st) {
  const id = st?.playerSnapshot?.vehicleId;
  return st?.vehicles?.vehicles?.find((car) => car.id === id) ?? null;
}

async function section(name, fn) {
  try {
    await fn();
  } catch (error) {
    record(`${name} section completed`, false, { error: error?.stack || String(error) });
    await shot(`failure-${name.replace(/[^a-z0-9]+/gi, '-')}.png`).catch(() => {});
  }
}

async function bootAndMovement() {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await waitReady();
  await sleep(700);
  await shot('01-title.png');
  const titleText = await page.locator('#screen-title').innerText();
  record('title screen renders BRICKFALL', titleText.includes('BRICKFALL'), { text: titleText.slice(0, 100) });
  record('WebGL canvas exists', await page.locator('#game-canvas').count() === 1);
  record('title has no console errors', consoleErrors.length === 0 && pageErrors.length === 0, {
    consoleErrors: consoleErrors.slice(0, 4), pageErrors: pageErrors.slice(0, 4),
  });

  await startFromTitle();
  await shot('02-playing-start.png');
  const started = await state();
  record('start enters playing state', started?.screen === 'playing', { screen: started?.screen });
  record('HUD appears with three weapons', await page.locator('#hud').isVisible() && started?.playerSnapshot?.weapons?.length === 3, {
    weapons: started?.playerSnapshot?.weapons?.map((weapon) => weapon.id),
  });
  record('pointer lock after start', started?.pointerLocked === true, { pointerLocked: started?.pointerLocked });

  await teleport(2.5, 0, 29, 0);
  const beforeW = (await state()).playerSnapshot.position;
  await holdKey('w', 900);
  const afterW = (await state()).playerSnapshot.position;
  const movedW = Math.hypot(afterW.x - beforeW.x, afterW.z - beforeW.z);
  record('W moves the player', movedW > 1.2, { movedMeters: Number(movedW.toFixed(2)) });

  const beforeD = (await state()).playerSnapshot.position;
  await holdKey('d', 550);
  const afterD = (await state()).playerSnapshot.position;
  record('D strafes the player', Math.hypot(afterD.x - beforeD.x, afterD.z - beforeD.z) > 0.5, {
    before: beforeD, after: afterD,
  });

  await teleport(2.5, 0, 35, 0);
  await page.keyboard.down('Shift');
  await page.keyboard.down('w');
  await sleep(550);
  const sprintState = await state();
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  record('Shift sprint is active', sprintState?.playerSnapshot?.sprinting === true, {
    sprinting: sprintState?.playerSnapshot?.sprinting,
  });

  await teleport(2.5, 0, 40, 0);
  await page.keyboard.press('Space');
  await sleep(140);
  const jumpState = await state();
  await sleep(900);
  const landedState = await state();
  record('jump leaves the ground and lands', jumpState?.player?.position?.y > 0.15 && landedState?.player?.onGround === true, {
    jumpY: jumpState?.player?.position?.y, landedY: landedState?.player?.position?.y, onGround: landedState?.player?.onGround,
  });

  await teleport(10, 0, 11, 0);
  await holdKey('w', 1200);
  const wallState = await state();
  record('facade blocks walking through a wall', wallState?.playerSnapshot?.position?.z > 8.5, {
    position: wallState?.playerSnapshot?.position, insideBuildingId: wallState?.playerSnapshot?.insideBuildingId,
  });
  await shot('03-wall-collision.png');

  await teleport(0, 0, 11, 0);
  await holdKey('w', 1400);
  const lobbyState = await state();
  record('enter The Meridian through south door', lobbyState?.playerSnapshot?.insideBuildingId === 0, {
    insideBuildingId: lobbyState?.playerSnapshot?.insideBuildingId,
    position: lobbyState?.playerSnapshot?.position,
  });
  await shot('04-meridian-interior.png');

  // The generator puts this stairwell in the west/north bay of The Meridian.
  // Start just inside the low end, clear of the west facade, and walk east (+X).
  await teleport(-16.6, 0, -15.8, -Math.PI / 2);
  await holdKey('w', 1700);
  const stairState = await state();
  record('Meridian stairs reach the upper floor', stairState?.playerSnapshot?.position?.y > 3.8 && stairState?.playerSnapshot?.insideBuildingId === 0, {
    position: stairState?.playerSnapshot?.position, insideBuildingId: stairState?.playerSnapshot?.insideBuildingId,
  });
  await shot('05-meridian-stairs.png');

  // Independent slab check at the landing beside the stair opening.
  await teleport(-10.5, 4.6, -15.8, -Math.PI / 2);
  await sleep(500);
  const landingState = await state();
  record('upper floor slab supports the player', landingState?.playerSnapshot?.position?.y > 4.2 && landingState?.player?.onGround === true, {
    position: landingState?.playerSnapshot?.position, onGround: landingState?.player?.onGround,
  });
  await shot('06-upper-floor.png');

  const cafe = (await page.evaluate(() => window.__BRICKFALL__.getBuildings())).find((building) => building.id === 2);
  const cafeDoorZ = cafe.center[2] + cafe.footprint.depth / 2;
  await teleport(cafe.center[0], 0, cafeDoorZ + 2, 0);
  await holdKey('w', 1400);
  const cafeState = await state();
  record('enter a second building', cafeState?.playerSnapshot?.insideBuildingId === 2, {
    insideBuildingId: cafeState?.playerSnapshot?.insideBuildingId, expected: 2,
  });
  await shot('07-second-building.png');
}

async function combat() {
  await resetToPlaying();
  await teleport(0, 0, 27, 0);
  await ensurePointerLock();

  for (const [key, id] of [['1', 'sidearm'], ['2', 'rifle'], ['3', 'rocket']]) {
    await page.keyboard.press(key);
    await sleep(150);
    const current = await state();
    record(`weapon slot ${key} selects ${id}`, current?.playerSnapshot?.activeWeapon === id, {
      activeWeapon: current?.playerSnapshot?.activeWeapon,
    });
  }

  await page.keyboard.press('1');
  await teleport(0, 0, 27, 0);
  const sidearmBefore = await state();
  await fire(100);
  const sidearmAfter = await state();
  record('sidearm fires and decrements ammo', sidearmAfter?.shotsFired > sidearmBefore?.shotsFired && sidearmAfter?.player?.ammo < sidearmBefore?.player?.ammo, {
    shotsBefore: sidearmBefore?.shotsFired, shotsAfter: sidearmAfter?.shotsFired,
    ammoBefore: sidearmBefore?.player?.ammo, ammoAfter: sidearmAfter?.player?.ammo,
  });

  await page.keyboard.press('2');
  const rifleBefore = await state();
  await fire(650);
  const rifleAfter = await state();
  const rifleHud = await snapshot();
  record('rifle automatic fire and ammo decrement', rifleAfter?.shotsFired > rifleBefore?.shotsFired + 1 && rifleAfter?.player?.ammo < rifleBefore?.player?.ammo, {
    shotsBefore: rifleBefore?.shotsFired, shotsAfter: rifleAfter?.shotsFired,
    ammoBefore: rifleBefore?.player?.ammo, ammoAfter: rifleAfter?.player?.ammo,
    hitMarkerSeen: lastFireHitMarker,
  });
  record('crosshair hit marker appears on a hit', lastFireHitMarker === true, {
    crosshair: rifleHud?.crosshair,
  });

  await page.keyboard.press('r');
  await sleep(120);
  const reloading = await state();
  record('R starts reload', reloading?.playerSnapshot?.reloading === true, {
    reloading: reloading?.playerSnapshot?.reloading, progress: reloading?.playerSnapshot?.reloadProgress,
  });
  await page.waitForFunction(() => {
    const ps = window.__BRICKFALL__.getState().playerSnapshot;
    const weapon = ps.weapons.find((item) => item.id === ps.activeWeapon);
    return weapon && !weapon.reloading && weapon.ammo === weapon.magazine;
  }, null, { timeout: 7000 }).catch(() => {});
  const reloaded = await state();
  record('reload refills the magazine', reloaded?.player?.ammo === reloaded?.playerSnapshot?.weapons?.find((weapon) => weapon.id === 'rifle')?.magazine, {
    ammo: reloaded?.player?.ammo,
  });

  await page.keyboard.press('3');
  const columns = await page.evaluate(() => window.__BRICKFALL__.getChunks(0)
    .filter((chunk) => chunk.kind === 'column' && chunk.floor === 0 && chunk.center.z > 8 && Math.abs(chunk.center.x) < 13)
    .sort((a, b) => a.center.x - b.center.x)
    .slice(0, 4)
    .map((chunk) => ({ id: chunk.id, x: chunk.center.x, z: chunk.center.z })));
  for (let shotIndex = 0; shotIndex < columns.length; shotIndex += 1) {
    const column = columns[shotIndex];
    const current = await state();
    if (current?.player?.ammo <= 0) {
      await page.keyboard.press('r');
      await page.waitForFunction(() => {
        const ps = window.__BRICKFALL__.getState().playerSnapshot;
        const weapon = ps.weapons.find((item) => item.id === ps.activeWeapon);
        return weapon && !weapon.reloading && weapon.ammo === weapon.magazine;
      }, null, { timeout: 7000 }).catch(() => {});
    }
    await teleport(column.x, 0, column.z + 7, 0);
    await ensurePointerLock();
    const pitch = await setPitch(0.075);
    const rocketBefore = await state();
    await fire(120);
    await sleep(1100);
    const rocketAfter = await state();
    record(`rocket ${shotIndex + 1} impacts south ground column ${column.id}`, rocketAfter?.shotsFired > rocketBefore?.shotsFired && rocketAfter?.explosionsProcessed > rocketBefore?.explosionsProcessed, {
      column, pitch,
      shotsBefore: rocketBefore?.shotsFired, shotsAfter: rocketAfter?.shotsFired,
      explosionsBefore: rocketBefore?.explosionsProcessed, explosionsAfter: rocketAfter?.explosionsProcessed,
      rocketsInFlight: rocketAfter?.player?.rockets,
    });
    if (shotIndex === 0) {
      record('rocket impact damages structure', (rocketAfter?.chunksDestroyed + rocketAfter?.chunksDetached) > (rocketBefore?.chunksDestroyed + rocketBefore?.chunksDetached), {
        destroyedBefore: rocketBefore?.chunksDestroyed, destroyedAfter: rocketAfter?.chunksDestroyed,
        detachedBefore: rocketBefore?.chunksDetached, detachedAfter: rocketAfter?.chunksDetached,
      });
      await shot('08-rocket-impact.png');
    }
  }
  const rocketFinal = await state();
  const meridianAfterRockets = rocketFinal?.buildingStatuses?.find((building) => building.buildingId === 0);
  info('rocket-only collapse result', {
    shotsFired: rocketFinal?.shotsFired,
    explosionsProcessed: rocketFinal?.explosionsProcessed,
    meridianDamage: meridianAfterRockets?.damage,
    collapsing: meridianAfterRockets?.collapsing,
    collapsed: meridianAfterRockets?.collapsed,
    leveled: meridianAfterRockets?.leveled,
  });
  record('real rockets can collapse The Meridian', meridianAfterRockets?.collapsing === true || meridianAfterRockets?.collapsed === true || meridianAfterRockets?.leveled === true, {
    damage: meridianAfterRockets?.damage, collapsing: meridianAfterRockets?.collapsing,
    collapsed: meridianAfterRockets?.collapsed, leveled: meridianAfterRockets?.leveled,
  });
  await shot('09-rocket-aftermath.png');
}

async function destruction() {
  await resetToPlaying();
  await teleport(0, 0, 36, 0);
  const before = await state();
  const beforeOthers = before.buildingStatuses.filter((building) => building.buildingId !== 0);

  await page.evaluate(() => window.__BRICKFALL__.explode(-12, 1.2, 4, 10.5, 560, 20));
  await sleep(500);
  await advance(1);
  const blasted = await state();
  record('debug explosion damages The Meridian', (blasted?.chunksDestroyed + blasted?.chunksDetached) > (before?.chunksDestroyed + before?.chunksDetached), {
    destroyedBefore: before?.chunksDestroyed, destroyedAfter: blasted?.chunksDestroyed,
    detachedBefore: before?.chunksDetached, detachedAfter: blasted?.chunksDetached,
  });
  record('explosion increments explosion counter', blasted?.explosionsProcessed > before?.explosionsProcessed, {
    before: before?.explosionsProcessed, after: blasted?.explosionsProcessed,
  });
  const blastCollateral = blasted?.buildingStatuses?.filter((building) => building.buildingId !== 0 && (building.damage > 0 || building.collapsed));
  record('blast leaves other buildings untouched', blastCollateral?.length === 0, {
    collateral: blastCollateral?.map((building) => ({ id: building.buildingId, damage: building.damage, collapsed: building.collapsed })),
  });
  await shot('10-debug-explosion.png');

  await page.evaluate(() => window.__BRICKFALL__.collapseBuilding(0));
  await sleep(400);
  const collapseEarly = await state();
  await shot('11-collapse-start.png');
  record('collapseStart is registered', collapseEarly?.collapseCount > before?.collapseCount && collapseEarly?.notifications?.some((notification) => notification.title.includes('COLLAPSE')), {
    collapseCount: collapseEarly?.collapseCount,
    notifications: collapseEarly?.notifications?.map((notification) => notification.title),
  });

  await advance(6);
  await sleep(400);
  const collapsed = await state();
  const meridian = collapsed?.buildingStatuses?.find((building) => building.buildingId === 0);
  const collateral = collapsed?.buildingStatuses?.filter((building) => building.buildingId !== 0 && (building.damage > 0 || building.collapsed));
  record('Meridian collapses and levels', meridian?.collapsed === true && meridian?.damage >= 0.62, {
    damage: meridian?.damage, collapsed: meridian?.collapsed, leveled: meridian?.leveled,
  });
  record('collapsed event and debris are present', collapsed?.leveledBuildings?.includes(0) && collapsed?.chunksDetached > 0, {
    leveledBuildings: collapsed?.leveledBuildings, chunksDetached: collapsed?.chunksDetached, activeDebris: collapsed?.activeDebris,
  });
  record('collapse objectives and notifications update', collapsed?.objectives?.some((objective) => objective.id === 'first-collapse' && objective.completed) && collapsed?.chaos > before?.chaos, {
    objectives: collapsed?.objectives?.map((objective) => ({ id: objective.id, completed: objective.completed })),
    chaosBefore: before?.chaos, chaosAfter: collapsed?.chaos, combo: collapsed?.combo, heat: collapsed?.heat,
    notifications: collapsed?.notifications?.map((notification) => notification.title),
  });
  record('untouched buildings stay untouched after collapse', collateral?.length === 0, {
    collateral: collateral?.map((building) => ({ id: building.buildingId, name: building.name, damage: building.damage, collapsed: building.collapsed })),
    beforeDamage: beforeOthers.map((building) => ({ id: building.buildingId, damage: building.damage })),
  });
  const stats = await page.evaluate(() => window.__BRICKFALL__.getStructuralStats());
  const statusTotal = collapsed?.buildingStatuses?.reduce((sum, building) => sum + building.totalChunks, 0);
  record('building damage stats are coherent', stats?.totalChunks === statusTotal && collapsed?.chunksDestroyed + collapsed?.chunksDetached >= 0, {
    totalChunks: stats?.totalChunks, statusTotal, destroyed: stats?.destroyedChunks, detached: stats?.detachedChunks,
  });
  await shot('12-rubble.png');
  info('visual sign/decor review', { screenshot: 'screenshots/qa/12-rubble.png', note: 'Inspect the captured pixels for floating signs and detached decorations.' });
}

async function driveToward(targetX, targetZ, maxMs = 15000) {
  const held = new Set();
  const setKey = async (key, enabled) => {
    if (enabled && !held.has(key)) { await page.keyboard.down(key); held.add(key); }
    if (!enabled && held.has(key)) { await page.keyboard.up(key); held.delete(key); }
  };
  const started = Date.now();
  let last = null;
  while (Date.now() - started < maxMs) {
    const current = await state();
    const car = await activeCar(current);
    if (!car || car.destroyed) { last = car; break; }
    last = car;
    const dx = targetX - car.position.x;
    const dz = targetZ - car.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 2.2 || car.position.z < 11.5) break;
    const desired = Math.atan2(dx, dz);
    const difference = wrapAngle(desired - car.heading);
    await setKey('w', distance > 3);
    await setKey('d', difference > 0.12);
    await setKey('a', difference < -0.12);
    await sleep(120);
  }
  for (const key of [...held]) await page.keyboard.up(key);
  return last;
}

async function vehicles() {
  await resetToPlaying();
  const trafficBefore = await state();
  await sleep(1200);
  const trafficAfter = await state();
  const movedTraffic = (trafficAfter?.vehicles?.vehicles ?? []).filter((car, index) => {
    const previous = trafficBefore?.vehicles?.vehicles?.[index];
    return car.id !== 1 && !car.aiPaused && previous && Math.hypot(car.position.x - previous.position.x, car.position.z - previous.position.z) > 0.25;
  });
  record('traffic cars move', movedTraffic.length > 0, { moved: movedTraffic.map((car) => car.id) });

  const npcBefore = (await snapshot())?.minimap?.entities?.filter((entity) => entity.kind === 'npc') ?? [];
  await sleep(1000);
  const npcAfter = (await snapshot())?.minimap?.entities?.filter((entity) => entity.kind === 'npc') ?? [];
  record('NPC crowd is present', npcAfter.length > 0, { npcEntities: npcAfter.length });
  if (npcBefore.length && npcAfter.length) {
    const movedNpcs = npcAfter.filter((npc) => {
      const previous = npcBefore.find((item) => item.id === npc.id);
      return previous && Math.hypot(npc.x - previous.x, npc.z - previous.z) > 0.1;
    });
    record('pedestrians move', movedNpcs.length > 0, { moved: movedNpcs.map((npc) => npc.id) });
  } else {
    info('pedestrian movement not measurable', { reason: 'No NPC minimap entities were exposed.' });
  }

  await teleport(6.4, 0, 34.6, -Math.PI / 2);
  const promptState = await state();
  record('starting car prompt appears', promptState?.playerSnapshot?.prompt?.text?.includes('STEAL'), {
    prompt: promptState?.playerSnapshot?.prompt,
  });
  await page.keyboard.press('e');
  await sleep(500);
  const entered = await state();
  record('E enters the starting car', entered?.playerSnapshot?.mode === 'vehicle' && entered?.playerSnapshot?.vehicleId === 1, {
    mode: entered?.playerSnapshot?.mode, vehicleId: entered?.playerSnapshot?.vehicleId,
  });

  const driveBefore = await activeCar(entered);
  await page.keyboard.down('w');
  await sleep(1600);
  const driving = await snapshot();
  await page.keyboard.up('w');
  await sleep(200);
  const driveAfterState = await state();
  const driveAfter = await activeCar(driveAfterState);
  const driveDistance = driveBefore && driveAfter ? Math.hypot(driveAfter.position.x - driveBefore.position.x, driveAfter.position.z - driveBefore.position.z) : 0;
  record('car accelerates and moves', driveDistance > 2 || driving?.vehicle?.speedKmh > 8, {
    distanceMeters: Number(driveDistance.toFixed(2)), speedKmh: driving?.vehicle?.speedKmh,
  });
  record('speedometer HUD is active', driving?.inVehicle === true && driving?.vehicle !== null && await page.locator('#speedometer').isVisible(), {
    speedKmh: driving?.vehicle?.speedKmh, gear: driving?.vehicle?.gear,
  });
  await shot('13-driving.png');

  const headingBeforeSteer = driveAfter?.heading;
  await page.keyboard.down('w');
  await page.keyboard.down('d');
  await sleep(550);
  await page.keyboard.up('d');
  await page.keyboard.up('w');
  const steered = await activeCar(await state());
  record('A/D steering changes vehicle heading', steered && Math.abs(wrapAngle(steered.heading - headingBeforeSteer)) > 0.03, {
    before: headingBeforeSteer, after: steered?.heading,
  });

  await page.keyboard.down('w');
  await sleep(500);
  await page.keyboard.down('Space');
  await sleep(450);
  const handbrake = await snapshot();
  await page.keyboard.up('Space');
  await page.keyboard.up('w');
  record('handbrake produces skid or braking', handbrake?.vehicle?.skidding === true || handbrake?.vehicle?.speedKmh < 20, {
    speedKmh: handbrake?.vehicle?.speedKmh, skidding: handbrake?.vehicle?.skidding,
  });
  await page.keyboard.down('s');
  await sleep(700);
  await page.keyboard.up('s');
  const braked = await snapshot();
  record('brake reduces speed', braked?.vehicle?.speedKmh < handbrake?.vehicle?.speedKmh + 1, {
    before: handbrake?.vehicle?.speedKmh, after: braked?.vehicle?.speedKmh,
  });

  await page.keyboard.press('e');
  await sleep(500);
  const exited = await state();
  record('E exits the car', exited?.playerSnapshot?.mode === 'foot', { mode: exited?.playerSnapshot?.mode });

  // Steal a moving traffic car when one is available.
  const traffic = (await state())?.vehicles?.vehicles?.find((car) => car.id !== 1 && !car.destroyed && !car.aiPaused);
  if (traffic) {
    await teleport(traffic.position.x + 1.4, 0, traffic.position.z, 0);
    await page.keyboard.press('e');
    await sleep(400);
    const stolen = await state();
    record('traffic car can be stolen', stolen?.playerSnapshot?.mode === 'vehicle' && stolen?.playerSnapshot?.vehicleId === traffic.id, {
      expectedId: traffic.id, actualId: stolen?.playerSnapshot?.vehicleId, mode: stolen?.playerSnapshot?.mode,
    });
    if (stolen?.playerSnapshot?.mode === 'vehicle') { await page.keyboard.press('e'); await sleep(300); }
  } else {
    record('traffic car can be stolen', false, { reason: 'No non-player traffic car available.' });
  }

  // Fresh car and a real keyboard-driven facade impact.
  await resetToPlaying();
  await teleport(6.4, 0, 34.6, -Math.PI / 2);
  await page.keyboard.press('e');
  await sleep(400);
  const collisionBefore = await state();
  const collisionCarBefore = await activeCar(collisionBefore);
  const damageBefore = collisionBefore?.buildingStatuses?.reduce((sum, building) => sum + building.damage, 0) ?? 0;
  const collisionCarAfter = await driveToward(8, 8);
  await sleep(500);
  const collisionAfter = await state();
  const damageAfter = collisionAfter?.buildingStatuses?.reduce((sum, building) => sum + building.damage, 0) ?? 0;
  const collisionCarAfterState = await activeCar(collisionAfter);
  record('driving into a facade damages structure', damageAfter > damageBefore, {
    damageBefore, damageAfter, carPosition: collisionCarAfterState?.position,
  });
  record('facade impact damages the vehicle without unexpected explosion', collisionCarAfterState && collisionCarAfterState.hp < (collisionCarBefore?.hp ?? Infinity) && !collisionCarAfterState.destroyed && collisionAfter?.screen === 'playing', {
    hpBefore: collisionCarBefore?.hp, hpAfter: collisionCarAfterState?.hp, destroyed: collisionCarAfterState?.destroyed,
    screen: collisionAfter?.screen, position: collisionCarAfterState?.position,
  });
  await shot('14-vehicle-facade.png');
  if (collisionAfter?.playerSnapshot?.mode === 'vehicle') { await page.keyboard.press('e'); await sleep(300); }
}

async function uiAndLayout() {
  await resetToPlaying();

  // Check the actual hit target while the normal pointer-lock flow is active.
  const hudHit = await page.evaluate(() => {
    const button = document.getElementById('btn-audio');
    const rect = button?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { id: null, reason: 'hidden' };
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { id: hit?.id || hit?.className || hit?.tagName, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  });
  record('HUD audio button is the pointer hit target', hudHit.id === 'btn-audio', hudHit);

  await page.keyboard.press('p');
  await waitScreen('paused');
  await shot('15-paused.png');
  record('P pauses the game', (await state())?.screen === 'paused');

  const audioBefore = (await state())?.audioEnabled;
  await page.locator('#btn-audio').click();
  await sleep(200);
  const audioAfter = (await state())?.audioEnabled;
  record('pause audio toggle works', audioAfter === !audioBefore, { before: audioBefore, after: audioAfter });
  await page.locator('#btn-audio').click();

  const musicBefore = (await state())?.musicEnabled;
  await page.locator('#btn-music').click();
  await sleep(200);
  const musicAfter = (await state())?.musicEnabled;
  record('pause music toggle works', musicAfter === !musicBefore, { before: musicBefore, after: musicAfter });
  await page.locator('#btn-music').click();

  const qualityBefore = (await state())?.quality;
  await page.locator('#btn-quality').click();
  await sleep(250);
  const qualityAfter = (await state())?.quality;
  record('quality toggle works', qualityAfter !== qualityBefore, { before: qualityBefore, after: qualityAfter });
  await page.locator('#btn-quality').click();

  await page.locator('#sensitivity').evaluate((element) => {
    element.value = '1.5';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(150);
  const sensitivityState = await state();
  record('sensitivity slider updates game setting', sensitivityState?.sensitivity === 1.5, {
    sensitivity: sensitivityState?.sensitivity, output: await page.locator('#sensitivity-value').innerText(),
  });

  // Keep the next resume unlocked so the HUD controls can be clicked directly.
  // This isolates DOM hit-testing from pointer-lock behavior.
  await page.evaluate(() => {
    const canvas = document.getElementById('game-canvas');
    canvas.requestPointerLock = () => Promise.resolve();
  });
  await page.locator('#btn-resume').click();
  await waitScreen('playing');
  await sleep(300);
  record('resume button returns to play', (await state())?.screen === 'playing');

  const hudAudioBefore = (await state())?.audioEnabled;
  await page.locator('#btn-audio').click();
  await sleep(200);
  const hudAudioAfter = (await state())?.audioEnabled;
  record('HUD audio button click works when unlocked', hudAudioAfter === !hudAudioBefore, { before: hudAudioBefore, after: hudAudioAfter });
  await page.locator('#btn-audio').click();
  const hudMusicBefore = (await state())?.musicEnabled;
  await page.locator('#btn-music').click();
  await sleep(200);
  record('HUD music button click works when unlocked', (await state())?.musicEnabled === !hudMusicBefore);
  await page.locator('#btn-music').click();

  await page.locator('#btn-pause').click();
  await waitScreen('paused');
  record('HUD pause button works', (await state())?.screen === 'paused');
  await page.keyboard.press('p');
  await waitScreen('playing');
  record('P resumes from pause', (await state())?.screen === 'playing');

  await page.keyboard.press('Escape');
  await waitScreen('paused');
  record('Escape pauses the game', (await state())?.screen === 'paused');
  await sleep(400);
  await page.keyboard.press('Escape');
  await waitScreen('playing');
  record('Escape resumes the game', (await state())?.screen === 'playing');

  const minimapBefore = (await snapshot())?.minimap;
  await teleport(12, 0, 38, 0);
  const minimapAfter = (await snapshot())?.minimap;
  record('minimap player marker updates', minimapBefore?.playerX !== minimapAfter?.playerX || minimapBefore?.playerZ !== minimapAfter?.playerZ, {
    before: { x: minimapBefore?.playerX, z: minimapBefore?.playerZ }, after: { x: minimapAfter?.playerX, z: minimapAfter?.playerZ },
  });

  await teleport(0, 0, 44, 0);
  await page.evaluate(() => {
    const api = window.__BRICKFALL__;
    const position = api.getState().playerSnapshot.position;
    api.explode(position.x, position.y + 0.8, position.z, 8, 9999, 8);
  });
  await waitScreen('dead');
  await shot('16-dead.png');
  record('lethal blast opens death screen', (await state())?.screen === 'dead');
  await page.locator('#btn-respawn').click();
  await waitScreen('playing');
  await sleep(400);
  const respawned = await state();
  record('respawn restores health and control', respawned?.playerSnapshot?.hp > 0 && respawned?.playerSnapshot?.dead === false, {
    hp: respawned?.playerSnapshot?.hp, dead: respawned?.playerSnapshot?.dead,
  });

  for (const [width, height, name] of [[1280, 800, '17-hud-1280.png'], [1920, 1080, '18-hud-1920.png']]) {
    await page.setViewportSize({ width, height });
    await sleep(500);
    await shot(name);
    const layout = await page.evaluate(() => {
      const ids = ['hud', 'objective-card', 'minimap', 'weapon-card', 'health-panel', 'speedometer', 'hud-controls'];
      const rects = Object.fromEntries(ids.map((id) => {
        const element = document.getElementById(id) || document.querySelector(`.${id}`);
        const rect = element?.getBoundingClientRect();
        return [id, rect ? { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } : null];
      }));
      return {
        viewport: { width: innerWidth, height: innerHeight },
        scroll: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
        rects,
      };
    });
    const noOverflow = layout.scroll.width <= width + 1 && layout.scroll.height <= height + 1;
    const noClippedHud = Object.values(layout.rects).every((rect) => !rect || (rect.x >= -1 && rect.y >= -1 && rect.right <= width + 1 && rect.bottom <= height + 1));
    record(`HUD fits ${width}x${height} without overflow`, noOverflow && noClippedHud, layout);
  }

  const perfSamples = [];
  for (let index = 0; index < 5; index += 1) {
    perfSamples.push(await page.evaluate(() => ({
      ...window.__BRICKFALL__.getPerformance(),
      heap: performance.memory?.usedJSHeapSize ?? null,
      at: performance.now(),
    })));
    await sleep(500);
  }
  evidence.performance = perfSamples;
  info('performance samples', { samples: perfSamples });
  info('renderer.info scope', {
    note: 'The debug bridge reads renderer.info after the final post-process pass. Calls/triangles describe that pass, not total scene complexity.',
  });
  record('renderer produces frames and finite memory stats', perfSamples.every((sample) => sample.calls > 0 && sample.triangles > 0 && Number.isFinite(sample.geometries) && Number.isFinite(sample.textures)), {
    first: perfSamples[0], last: perfSamples.at(-1),
  });

  // Restart must reload to a clean title state.
  await page.keyboard.press('p');
  await waitScreen('paused');
  await page.locator('#btn-restart-pause').click();
  await waitReady();
  const restarted = await state();
  record('restart reloads to a clean title', restarted?.screen === 'title' && restarted?.chaos === 0, {
    screen: restarted?.screen, chaos: restarted?.chaos,
  });
}

async function main() {
  try {
    const response = await fetch(BASE_URL, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    throw new Error(`BRICKFALL is not reachable at ${BASE_URL}. Start the existing dev server first. ${error?.message || error}`);
  }

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: process.env.HEADLESS !== '0',
    args: [
      '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-webgl', '--mute-audio',
      '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`console: ${message.text()}`);
  });

  await section('boot and movement', bootAndMovement);
  await section('combat', combat);
  await section('destruction', destruction);
  await section('vehicles', vehicles);
  await section('UI and layout', uiAndLayout);

  record('no console or page errors during QA', consoleErrors.length === 0 && pageErrors.length === 0, {
    consoleErrors: consoleErrors.slice(0, 10), pageErrors: pageErrors.slice(0, 10),
  });
}

async function finish(exitCode) {
  const failed = results.filter((result) => result.ok === false);
  const passed = results.filter((result) => result.ok === true);
  const output = {
    baseUrl: BASE_URL,
    generatedAt: new Date().toISOString(),
    summary: { passed: passed.length, failed: failed.length, informational: results.filter((result) => result.ok === null).length },
    results,
    consoleErrors,
    pageErrors,
    evidence,
  };
  fs.writeFileSync(path.join(SHOTS, 'qa-results.json'), JSON.stringify(output, null, 2));
  console.log(`\nQA ${passed.length}/${passed.length + failed.length} boolean checks passed; ${failed.length} failed.`);
  if (failed.length) console.log(`FAILED: ${failed.map((result) => result.name).join(', ')}`);
  if (browser) await browser.close().catch(() => {});
  process.exitCode = exitCode;
}

main().then(() => finish(results.some((result) => result.ok === false) ? 1 : 0)).catch(async (error) => {
  console.error('[qa] fatal:', error?.stack || error);
  if (page) await shot('fatal.png').catch(() => {});
  await finish(1);
});
