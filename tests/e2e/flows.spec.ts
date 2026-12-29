import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

type AircraftId = 'mig29' | 'an2';
type BiomeId = 'european-city' | 'siberian-tundra' | 'northern-levant';

const SHOT_DIR = process.env.PLAYWRIGHT_SHOT_DIR ?? '';
const INVERTED_THRESHOLD_RAD = (115 * Math.PI) / 180;

async function maybeShot(page: Page, filename: string): Promise<void> {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, filename) });
}

async function waitForRenderedFrames(page: Page, minDelta = 4, timeoutMs = 45_000): Promise<void> {
  const start = await page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0);
  await expect
    .poll(
      async () => page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0),
      { timeout: timeoutMs },
    )
    .toBeGreaterThanOrEqual(start + minDelta);
}

function wrapAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

interface BoxInfo {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

async function assertHudLayoutClean(page: Page, aircraftId: AircraftId): Promise<void> {
  const selectors =
    aircraftId === 'mig29'
      ? [
          '.lh-mig-heading-wrap',
          '.lh-mig-readout-left',
          '.lh-mig-readout-right',
          '.lh-mig-bottom-left',
          '.lh-mig-bottom-right',
          '.lh-hud-topbar-right',
        ]
      : ['.lh-an2-cluster', '.lh-an2-side-plate', '.lh-hud-topbar-right'];

  const boxes: BoxInfo[] = await page.evaluate((sels) => {
    const out: BoxInfo[] = [];
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      out.push({ name: sel, x: r.x, y: r.y, width: r.width, height: r.height });
    }
    return out;
  }, selectors);

  expect(boxes.length, `Expected HUD elements for ${aircraftId}`).toBe(selectors.length);

  // Check viewport clipping at 1280x720
  for (const b of boxes) {
    expect(b.x, `${b.name} left edge clipped`).toBeGreaterThanOrEqual(0);
    expect(b.y, `${b.name} top edge clipped`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${b.name} right edge clipped`).toBeLessThanOrEqual(1280.5);
    expect(b.y + b.height, `${b.name} bottom edge clipped`).toBeLessThanOrEqual(720.5);
  }

  // Check pairwise non-overlap
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlapX = a.x < b.x + b.width - 1 && a.x + a.width > b.x + 1;
      const overlapY = a.y < b.y + b.height - 1 && a.y + a.height > b.y + 1;
      expect(
        overlapX && overlapY,
        `HUD overlap detected between ${a.name} and ${b.name}`,
      ).toBe(false);
    }
  }
}

function attachErrorCollector(page: Page): { consoleErrors: string[]; pageErrors: string[] } {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

test.describe('Low Horizon v1.1 — Core Flows, Aerobatics, All 6 Combos & Visual Captures', () => {
  test('Hangar live 3D preview (MiG-29 & An-2) and Landscape 3-card selector', async ({ page }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await expect(page.getByTestId('screen-hangar')).toBeVisible();
    await waitForRenderedFrames(page, 6);

    const initialState = await page.evaluate(() => ({
      state: window.__lowHorizon?.getState(),
      selection: window.__lowHorizon?.getSelection(),
      settings: window.__lowHorizon?.getSettings(),
      stats: window.__lowHorizon?.getPowerStats(),
    }));
    expect(initialState.state).toBe('HANGAR');
    expect(initialState.selection?.aircraftId).toBe('mig29');
    expect(initialState.settings?.powerMode).toBe('quality');
    expect(initialState.stats?.mode).toBe('quality');
    expect(initialState.stats?.triangles ?? 0).toBeGreaterThan(200);
    await maybeShot(page, '01-hangar-mig29.png');

    // Switch to An-2
    await page.getByTestId('aircraft-card-an2').click();
    await waitForRenderedFrames(page, 6);
    const an2Sel = await page.evaluate(() => window.__lowHorizon?.getSelection().aircraftId);
    expect(an2Sel).toBe('an2');
    await maybeShot(page, '02-hangar-an2.png');

    // Advance to Landscape Select
    await page.getByTestId('btn-confirm-aircraft').click();
    await expect(page.getByTestId('screen-landscape')).toBeVisible();
    await expect(page.getByTestId('biome-card-european-city')).toBeVisible();
    await expect(page.getByTestId('biome-card-siberian-tundra')).toBeVisible();
    await expect(page.getByTestId('biome-card-northern-levant')).toBeVisible();
    await maybeShot(page, '03-landscape-select.png');

    // Verify back to hangar works cleanly
    await page.getByTestId('btn-back-hangar').click();
    await expect(page.getByTestId('screen-hangar')).toBeVisible();

    expect(consoleErrors, 'Console errors detected').toEqual([]);
    expect(pageErrors, 'Uncaught page errors detected').toEqual([]);
  });

  test('All 6 aircraft × landscape combinations: Chase + Cockpit + HUDs (4-dial An-2) + zero errors', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    const combos: Array<{ aircraft: AircraftId; biome: BiomeId; shotCockpit: boolean }> = [
      { aircraft: 'mig29', biome: 'european-city', shotCockpit: true },
      { aircraft: 'mig29', biome: 'siberian-tundra', shotCockpit: false },
      { aircraft: 'mig29', biome: 'northern-levant', shotCockpit: true },
      { aircraft: 'an2', biome: 'european-city', shotCockpit: false },
      { aircraft: 'an2', biome: 'siberian-tundra', shotCockpit: true },
      { aircraft: 'an2', biome: 'northern-levant', shotCockpit: true },
    ];

    for (const combo of combos) {
      await expect(page.getByTestId('screen-hangar')).toBeVisible();
      await page.getByTestId(`aircraft-card-${combo.aircraft}`).click();
      await page.getByTestId('btn-confirm-aircraft').click();
      await expect(page.getByTestId('screen-landscape')).toBeVisible();
      await page.getByTestId(`biome-card-${combo.biome}`).click();
      await page.getByTestId('btn-launch-flight').click();

      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getState()))
        .toBe('FLYING');

      // Let flight advance several frames so aircraft moves into corridor
      await waitForRenderedFrames(page, 6);

      const flightInfo = await page.evaluate(() => ({
        flight: window.__lowHorizon?.getFlightState(),
        settings: window.__lowHorizon?.getSettings(),
        stats: window.__lowHorizon?.getPowerStats(),
      }));

      expect(flightInfo.flight).not.toBeNull();
      expect(flightInfo.flight!.position.z, `${combo.aircraft}/${combo.biome} forward motion`).toBeLessThan(-1);
      expect(flightInfo.flight!.agl, `${combo.aircraft}/${combo.biome} safe AGL`).toBeGreaterThan(20);
      expect(flightInfo.settings?.cameraMode).toBe('chase');
      expect(flightInfo.stats?.mode).toBe('quality');
      expect(flightInfo.stats?.drawCalls ?? 0).toBeGreaterThan(0);
      expect(flightInfo.stats?.drawCalls ?? 999).toBeLessThanOrEqual(220);

      // Verify era-specific HUD visibility & v1.1 widgets
      if (combo.aircraft === 'mig29') {
        await expect(page.getByTestId('hud-mig29')).toBeVisible();
        await expect(page.getByTestId('hud-an2')).toBeHidden();
        await expect(page.getByTestId('hud-mig-inv')).toBeHidden();
      } else {
        await expect(page.getByTestId('hud-an2')).toBeVisible();
        await expect(page.getByTestId('hud-mig29')).toBeHidden();
        await expect(page.getByTestId('an2-attitude-dial')).toBeVisible();
        const dialCount = await page.locator('.lh-an2-cluster .lh-an2-dial').count();
        expect(dialCount, 'An-2 must render 4 vintage analog dials').toBe(4);
      }

      // Verify top-right power badge reflects Quality mode
      await expect(page.getByTestId('hud-power-badge')).toContainText('QUAL');

      // Verify no HUD overlap or clipping at 1280x720
      await assertHudLayoutClean(page, combo.aircraft);

      // Capture Chase view screenshot
      await maybeShot(page, `04-chase-${combo.aircraft}-${combo.biome}.png`);

      // For MiG-29 in Northern Levant & European City, fly deeper into the biome for visual audit
      if (
        SHOT_DIR &&
        combo.aircraft === 'mig29' &&
        (combo.biome === 'european-city' || combo.biome === 'northern-levant')
      ) {
        await page.keyboard.down('KeyW');
        await waitForRenderedFrames(page, 16);
        await page.keyboard.up('KeyW');
        await maybeShot(page, `10-midflight-${combo.biome}.png`);
      }

      // Toggle Cockpit view via keyboard 'C'
      await page.keyboard.press('KeyC');
      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getSettings().cameraMode))
        .toBe('cockpit');
      await waitForRenderedFrames(page, 4);

      if (combo.shotCockpit) {
        await maybeShot(page, `05-cockpit-${combo.aircraft}-${combo.biome}.png`);
      }

      // Toggle back to Chase
      await page.keyboard.press('KeyC');
      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getSettings().cameraMode))
        .toBe('chase');

      // Open Pause and return to Hangar for next combination
      await page.keyboard.press('KeyP');
      await expect(page.getByTestId('modal-pause')).toBeVisible();
      await page.getByTestId('btn-return-hangar').click();
      await expect(page.getByTestId('screen-hangar')).toBeVisible();
    }

    expect(consoleErrors, 'Console errors detected across 6 combos').toEqual([]);
    expect(pageErrors, 'Uncaught page errors detected across 6 combos').toEqual([]);
  });

  test('GTA San Andreas controls (W/S, Shift/Ctrl, Q/E) & full 360° barrel roll (A/D) with roll-safe camera', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await page.getByTestId('aircraft-card-mig29').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-european-city').click();
    await page.getByTestId('btn-launch-flight').click();
    await expect
      .poll(() => page.evaluate(() => window.__lowHorizon?.getState()))
      .toBe('FLYING');
    await waitForRenderedFrames(page, 8);

    // 1. W / S Throttle control
    const thrStart = await page.evaluate(() => window.__lowHorizon?.getFlightState()?.throttle ?? 0);
    await page.keyboard.down('KeyW');
    await waitForRenderedFrames(page, 10);
    await page.keyboard.up('KeyW');
    const thrAfterW = await page.evaluate(() => window.__lowHorizon?.getFlightState()?.throttle ?? 0);
    expect(thrAfterW, 'W must increase throttle').toBeGreaterThan(thrStart + 0.05);

    await page.keyboard.down('KeyS');
    await waitForRenderedFrames(page, 12);
    await page.keyboard.up('KeyS');
    const thrAfterS = await page.evaluate(() => window.__lowHorizon?.getFlightState()?.throttle ?? 0);
    expect(thrAfterS, 'S must decrease throttle').toBeLessThan(thrAfterW - 0.05);

    // Restore cruise throttle
    await page.keyboard.down('KeyW');
    await waitForRenderedFrames(page, 10);
    await page.keyboard.up('KeyW');

    // 2. Shift / Ctrl Pitch control (default: Shift = nose up, Ctrl = nose down)
    await page.keyboard.down('ShiftLeft');
    await waitForRenderedFrames(page, 8);
    await page.keyboard.up('ShiftLeft');
    const pitchAfterShift = await page.evaluate(
      () => window.__lowHorizon?.getFlightState()?.pitch ?? 0,
    );
    expect(pitchAfterShift, 'ShiftLeft must pitch nose UP (> 0.05)').toBeGreaterThan(0.05);

    await page.keyboard.down('ControlLeft');
    await waitForRenderedFrames(page, 10);
    await page.keyboard.up('ControlLeft');
    const pitchAfterCtrl = await page.evaluate(
      () => window.__lowHorizon?.getFlightState()?.pitch ?? 0,
    );
    expect(pitchAfterCtrl, 'ControlLeft must pitch nose DOWN relative to Shift').toBeLessThan(
      pitchAfterShift - 0.08,
    );

    // Gently climb back to a comfortable altitude for yaw + 360° barrel roll
    await page.keyboard.down('ShiftLeft');
    await waitForRenderedFrames(page, 10);
    await page.keyboard.up('ShiftLeft');

    // 3. Q / E Rudder Yaw control
    const yawStart = await page.evaluate(() => window.__lowHorizon?.getFlightState()?.yaw ?? 0);
    await page.keyboard.down('KeyQ');
    await waitForRenderedFrames(page, 8);
    await page.keyboard.up('KeyQ');
    const yawAfterQ = await page.evaluate(() => window.__lowHorizon?.getFlightState()?.yaw ?? 0);
    const deltaQ = wrapAngle(yawAfterQ - yawStart);
    expect(deltaQ, 'Q rudder must yaw heading LEFT (positive yaw delta)').toBeGreaterThan(0.02);

    await page.keyboard.down('KeyE');
    await waitForRenderedFrames(page, 14);
    await page.keyboard.up('KeyE');
    const yawAfterE = await page.evaluate(() => window.__lowHorizon?.getFlightState()?.yaw ?? 0);
    const deltaE = wrapAngle(yawAfterE - yawAfterQ);
    expect(deltaE, 'E rudder must yaw heading RIGHT (negative yaw delta)').toBeLessThan(-0.04);

    // 4. Full 360° Barrel Roll (D) + MiG INV badge + Smooth Roll-Safe Chase Camera
    let seenPositiveBank = false;
    let seenInverted = false;
    let seenInvBadge = false;
    let seenNegativeAfterInv = false;
    let completedFull360 = false;
    let capturedInvShot = false;
    let minCamUpY = Infinity;
    let maxCamUpYJump = 0;
    let prevCamUpY: number | null = null;
    let maxAbsRollSeen = 0;

    await page.keyboard.down('KeyD');
    const rollDeadline = Date.now() + 90_000;
    while (Date.now() < rollDeadline && !completedFull360) {
      await waitForRenderedFrames(page, 1);
      const sample = await page.evaluate(() => {
        const fs = window.__lowHorizon?.getFlightState();
        const camUp = window.__lowHorizon?.getCameraUp?.();
        const invEl = document.querySelector('[data-testid="hud-mig-inv"]');
        const invVisible = Boolean(invEl && !invEl.classList.contains('lh-hidden'));
        return { fs, camUp, invVisible };
      });

      expect(sample.fs, 'FlightState must remain active during barrel roll').not.toBeNull();
      const roll = sample.fs!.roll;
      const absRoll = Math.abs(roll);
      if (absRoll > maxAbsRollSeen) maxAbsRollSeen = absRoll;

      if (sample.camUp) {
        if (sample.camUp.y < minCamUpY) minCamUpY = sample.camUp.y;
        if (prevCamUpY !== null) {
          const jump = Math.abs(sample.camUp.y - prevCamUpY);
          if (jump > maxCamUpYJump) maxCamUpYJump = jump;
        }
        prevCamUpY = sample.camUp.y;
      }

      if (roll > 0.7) {
        seenPositiveBank = true;
      }
      if (seenPositiveBank && absRoll > INVERTED_THRESHOLD_RAD) {
        seenInverted = true;
        if (sample.invVisible) {
          seenInvBadge = true;
          if (!capturedInvShot && absRoll > 2.3) {
            capturedInvShot = true;
            await maybeShot(page, '09-inverted-barrel-roll-mig29.png');
          }
        }
      }
      if (seenInverted && roll < -0.5) {
        seenNegativeAfterInv = true;
      }
      if (seenNegativeAfterInv && absRoll < 0.55) {
        completedFull360 = true;
      }
    }
    await page.keyboard.up('KeyD');

    // Fallback inverted shot if roll passed quickly through 2.3 rad
    expect(seenPositiveBank, 'Barrel roll must pass through positive right bank').toBe(true);
    expect(seenInverted, `Barrel roll must pass through inverted (|roll| > 115°), max=${maxAbsRollSeen.toFixed(2)}`).toBe(true);
    expect(seenInvBadge, 'MiG-29 HUD must display INV badge when inverted').toBe(true);
    expect(seenNegativeAfterInv, 'Barrel roll must cross ±π into left bank').toBe(true);
    expect(completedFull360, 'Barrel roll must complete full 360° back to upright').toBe(true);
    expect(minCamUpY, 'Chase camera up.y must stay upright (> 0.35) through 360° roll').toBeGreaterThan(0.35);
    expect(maxCamUpYJump, 'Chase camera up.y must remain smooth without horizon flip snap').toBeLessThan(0.35);

    // Verify finite state & opposite roll direction with KeyA
    await waitForRenderedFrames(page, 4);
    const postRoll = await page.evaluate(() => window.__lowHorizon?.getFlightState());
    expect(Number.isFinite(postRoll?.roll ?? NaN)).toBe(true);
    expect(Number.isFinite(postRoll?.quaternion.w ?? NaN)).toBe(true);

    await page.keyboard.down('KeyA');
    await waitForRenderedFrames(page, 6);
    await page.keyboard.up('KeyA');
    const rollAfterA = await page.evaluate(() => window.__lowHorizon?.getFlightState()?.roll ?? 0);
    expect(rollAfterA, 'KeyA must roll left (negative bank)').toBeLessThan(-0.15);

    console.log(
      `[AEROBATICS] Full 360° roll passed: maxAbsRoll=${maxAbsRollSeen.toFixed(2)} rad, minCamUpY=${minCamUpY.toFixed(3)}, maxCamUpYJump=${maxCamUpYJump.toFixed(3)}, invBadge=${seenInvBadge}`,
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Pause menu (P/Esc): 3-tier Power Modes, Invert Pitch (Shift/Ctrl), GTA Controls ref, Resume, Restart, Hangar', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await page.getByTestId('aircraft-card-mig29').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-european-city').click();
    await page.getByTestId('btn-launch-flight').click();
    await waitForRenderedFrames(page, 8);

    // Default pitch check: ShiftLeft = nose up (pitch > 0)
    await page.keyboard.down('ShiftLeft');
    await waitForRenderedFrames(page, 8);
    const pitchDefault = await page.evaluate(
      () => window.__lowHorizon?.getFlightState()?.pitch ?? 0,
    );
    await page.keyboard.up('ShiftLeft');
    expect(pitchDefault, 'Default ShiftLeft should pitch nose UP (> 0.05)').toBeGreaterThan(0.05);

    // Pause with Escape
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('modal-pause')).toBeVisible();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('PAUSED');

    // Verify updated GTA Controls reference and accurate Invert Pitch hint are present
    const pauseModal = page.getByTestId('modal-pause');
    await expect(pauseModal).toContainText('Throttle');
    await expect(pauseModal).toContainText('W / S');
    await expect(pauseModal).toContainText('Pitch');
    await expect(pauseModal).toContainText('Shift / Ctrl');
    await expect(pauseModal).toContainText('default: Shift/↑ nose up');
    await expect(pauseModal).toContainText('Roll (360°)');
    await expect(pauseModal).toContainText('A / D');
    await expect(pauseModal).toContainText('Rudder / Yaw');
    await expect(pauseModal).toContainText('Q / E');
    await expect(pauseModal).toContainText('Orbit & Zoom Camera (360° mid-flight)');
    await expect(pauseModal).toContainText('Mouse Drag / Wheel');
    await expect(pauseModal).toContainText('Reset Camera Behind Plane');
    await expect(pauseModal).toContainText('V / Double-Click');

    await maybeShot(page, '06-pause-modal.png');

    // Verify 3-tier power mode buttons: Quality (default) -> Balanced -> Eco -> Quality
    await expect(page.getByTestId('toggle-power-quality')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('toggle-power-balanced').click();
    expect(await page.evaluate(() => window.__lowHorizon?.getSettings().powerMode)).toBe('balanced');
    expect(await page.evaluate(() => window.__lowHorizon?.getPowerStats().mode)).toBe('balanced');

    await page.getByTestId('toggle-power-eco').click();
    expect(await page.evaluate(() => window.__lowHorizon?.getSettings().powerMode)).toBe('eco');
    expect(await page.evaluate(() => window.__lowHorizon?.getPowerStats().mode)).toBe('eco');

    await page.getByTestId('toggle-power-quality').click();
    expect(await page.evaluate(() => window.__lowHorizon?.getSettings().powerMode)).toBe('quality');
    expect(await page.evaluate(() => window.__lowHorizon?.getPowerStats().mode)).toBe('quality');

    // Toggle Invert Pitch on
    await page.getByTestId('toggle-invert-pitch').click();
    expect(await page.evaluate(() => window.__lowHorizon?.getSettings().invertPitch)).toBe(true);

    // Resume via button
    await page.getByTestId('btn-resume').click();
    await expect(page.getByTestId('modal-pause')).toBeHidden();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('FLYING');

    // Verify Inverted pitch: holding ShiftLeft now pitches nose DOWN (< -0.02)
    await page.keyboard.down('ShiftLeft');
    await expect
      .poll(
        () => page.evaluate(() => window.__lowHorizon?.getFlightState()?.pitch ?? 0),
        { timeout: 12_000, message: 'Inverted ShiftLeft should pitch nose DOWN (< -0.02)' },
      )
      .toBeLessThan(-0.02);
    await page.keyboard.up('ShiftLeft');

    // Open pause via P and test Restart
    await page.keyboard.press('KeyP');
    await expect(page.getByTestId('modal-pause')).toBeVisible();
    await page.getByTestId('btn-pause-restart').click();
    await expect(page.getByTestId('modal-pause')).toBeHidden();
    const afterRestart = await page.evaluate(() => window.__lowHorizon?.getFlightState());
    expect(Math.abs(afterRestart?.position.z ?? 999)).toBeLessThan(150);

    // Return to Hangar
    await page.keyboard.press('KeyP');
    await page.getByTestId('btn-return-hangar').click();
    await expect(page.getByTestId('screen-hangar')).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Crash overlay & recovery: Rewind ~5s (Space, upright climb) and Restart (R)', async ({ page }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await page.getByTestId('aircraft-card-an2').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-siberian-tundra').click();
    await page.getByTestId('btn-launch-flight').click();

    // Fly forward for ~20 frames to populate rewind buffer & verify An-2 attitude dial updates with roll
    await page.keyboard.down('KeyD');
    await waitForRenderedFrames(page, 6);
    const attTransformBanked = await page
      .getByTestId('an2-attitude-card')
      .getAttribute('transform');
    await page.keyboard.up('KeyD');
    expect(attTransformBanked ?? '').toContain('rotate(');

    await waitForRenderedFrames(page, 14);
    const preCrashZ = await page.evaluate(
      () => window.__lowHorizon?.getFlightState()?.position.z ?? 0,
    );
    expect(preCrashZ).toBeLessThan(-5);

    // Trigger crash
    await page.evaluate(() => window.__lowHorizon?.teleportToCrash());
    await expect(page.getByTestId('overlay-crash')).toBeVisible();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('CRASHED');
    await maybeShot(page, '07-crash-overlay.png');

    // Rewind via Space
    await page.keyboard.press('Space');
    await expect(page.getByTestId('overlay-crash')).toBeHidden();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('FLYING');

    const postRewind = await page.evaluate(() => window.__lowHorizon?.getFlightState());
    expect(postRewind).not.toBeNull();
    expect(postRewind!.agl, 'Rewind must restore safe >=24m clearance').toBeGreaterThanOrEqual(24);
    expect(postRewind!.pitch, 'Rewind must restore non-diving attitude').toBeGreaterThanOrEqual(0);
    expect(Math.abs(postRewind!.roll), 'Rewind must restore upright wings').toBeLessThan(0.15);

    // Advance then crash again and test Restart via 'R'
    await waitForRenderedFrames(page, 12);
    await page.evaluate(() => window.__lowHorizon?.teleportToCrash());
    await expect(page.getByTestId('overlay-crash')).toBeVisible();

    await page.keyboard.press('KeyR');
    await expect(page.getByTestId('overlay-crash')).toBeHidden();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('FLYING');

    const postRestart = await page.evaluate(() => window.__lowHorizon?.getFlightState());
    expect(Math.abs(postRestart?.position.z ?? 999)).toBeLessThan(120);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Arrival overlay, orbit camera, and Fly Again / Change Landscape / Change Plane', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await page.getByTestId('aircraft-card-mig29').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-northern-levant').click();
    await page.getByTestId('btn-launch-flight').click();
    await waitForRenderedFrames(page, 10);

    // Enter Point B beacon volume
    await page.evaluate(() => window.__lowHorizon?.teleportToBeacon());
    await expect(page.getByTestId('overlay-arrival')).toBeVisible();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('ARRIVED');

    // Verify orbit animation runs while on Arrival screen
    await waitForRenderedFrames(page, 8);
    await expect(page.getByTestId('overlay-arrival')).toContainText('MiG-29');
    await expect(page.getByTestId('overlay-arrival')).toContainText('Northern Levant');
    await maybeShot(page, '08-arrival-overlay.png');

    // Fly Again
    await page.getByTestId('btn-fly-again').click();
    await expect(page.getByTestId('overlay-arrival')).toBeHidden();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('FLYING');

    // Arrive again -> Change Landscape
    await waitForRenderedFrames(page, 5);
    await page.evaluate(() => window.__lowHorizon?.teleportToBeacon());
    await expect(page.getByTestId('overlay-arrival')).toBeVisible();
    await page.getByTestId('btn-change-landscape').click();
    await expect(page.getByTestId('screen-landscape')).toBeVisible();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('LANDSCAPE_SELECT');

    // Launch -> Arrive again -> Change Plane
    await page.getByTestId('btn-launch-flight').click();
    await waitForRenderedFrames(page, 5);
    await page.evaluate(() => window.__lowHorizon?.teleportToBeacon());
    await expect(page.getByTestId('overlay-arrival')).toBeVisible();
    await page.getByTestId('btn-change-plane').click();
    await expect(page.getByTestId('screen-hangar')).toBeVisible();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('HANGAR');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Mid-flight 360° free-orbit camera: mouse drag to frontal view (~180°), wheel zoom, and V reset', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await page.getByTestId('aircraft-card-mig29').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-european-city').click();
    await page.getByTestId('btn-launch-flight').click();
    await expect
      .poll(() => page.evaluate(() => window.__lowHorizon?.getState()))
      .toBe('FLYING');
    await waitForRenderedFrames(page, 6);

    const readOrbit = () =>
      page.evaluate(() => {
        const api = window.__lowHorizon as
          | (typeof window.__lowHorizon & {
              getCameraOrbit?: () => {
                yaw: number;
                pitch: number;
                zoom: number;
                targetYaw: number;
                targetPitch: number;
                targetZoom: number;
              };
            })
          | undefined;
        return api?.getCameraOrbit?.() ?? null;
      });

    const initialOrbit = await readOrbit();
    expect(initialOrbit, 'getCameraOrbit() debug helper must be available').not.toBeNull();
    expect(Math.abs(initialOrbit!.yaw)).toBeLessThan(0.05);
    expect(Math.abs(initialOrbit!.pitch)).toBeLessThan(0.05);
    expect(initialOrbit!.zoom).toBeCloseTo(1.0, 2);

    const zBefore = await page.evaluate(
      () => window.__lowHorizon?.getFlightState()?.position.z ?? 0,
    );

    // Drag left mouse button ~628 px horizontally across canvas to pan ~180° to a frontal view
    await page.mouse.move(960, 360);
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(332, 340, { steps: 14 });
    await page.mouse.up({ button: 'left' });

    // Scroll wheel to zoom in slightly on the approaching aircraft
    await page.mouse.move(640, 360);
    await page.mouse.wheel(0, -180);

    // Wait for exponential orbit smoothing to settle near frontal (~180°) & zoomed in
    await expect
      .poll(async () => {
        const o = await readOrbit();
        return o ? Math.abs(o.yaw) : 0;
      }, { timeout: 30_000 })
      .toBeGreaterThan(2.5);

    const frontalOrbit = await readOrbit();
    expect(Math.abs(frontalOrbit!.targetYaw), 'Frontal orbit targetYaw ~ π rad').toBeGreaterThan(2.7);
    expect(frontalOrbit!.targetZoom, 'Wheel zoom-in must reduce targetZoom < 1.0').toBeLessThan(0.98);
    expect(frontalOrbit!.zoom, 'Smoothed zoom must move < 0.99').toBeLessThan(0.99);

    // Verify aircraft kept flying smoothly forward while camera orbited
    const flightMid = await page.evaluate(() => window.__lowHorizon?.getFlightState());
    expect(flightMid).not.toBeNull();
    expect(flightMid!.position.z, 'Aircraft must keep flying forward during orbit').toBeLessThan(
      zBefore - 20,
    );
    expect(flightMid!.agl).toBeGreaterThan(20);

    // Capture frontal mid-flight orbit screenshot (plane flying toward camera)
    await maybeShot(page, '11-frontal-orbit-mig29.png');

    // Press V to smoothly recenter camera behind the tail
    await page.keyboard.press('KeyV');
    await expect
      .poll(async () => {
        const o = await readOrbit();
        return o
          ? Math.max(Math.abs(o.yaw), Math.abs(o.pitch), Math.abs(o.zoom - 1.0))
          : 99;
      }, { timeout: 30_000 })
      .toBeLessThan(0.15);

    const resetOrbit = await readOrbit();
    expect(Math.abs(resetOrbit!.targetYaw)).toBeLessThan(0.01);
    expect(Math.abs(resetOrbit!.targetPitch)).toBeLessThan(0.01);
    expect(resetOrbit!.targetZoom).toBeCloseTo(1.0, 2);

    console.log(
      `[ORBIT] Frontal orbit passed: yaw=${frontalOrbit!.yaw.toFixed(2)} rad, zoom=${frontalOrbit!.zoom.toFixed(2)}, resetYaw=${resetOrbit!.yaw.toFixed(3)} rad`,
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
