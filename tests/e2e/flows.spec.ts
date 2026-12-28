import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

type AircraftId = 'mig29' | 'an2';
type BiomeId = 'european-city' | 'siberian-tundra' | 'northern-levant';

const SHOT_DIR = process.env.PLAYWRIGHT_SHOT_DIR ?? '';

async function maybeShot(page: Page, filename: string): Promise<void> {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, filename) });
}

async function waitForRenderedFrames(page: Page, minDelta = 4): Promise<void> {
  const start = await page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0);
  await expect
    .poll(
      async () => page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0),
      { timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(start + minDelta);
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

test.describe('Low Horizon — Core Flows, All 6 Combos & Visual Captures', () => {
  test('Hangar live 3D preview (MiG-29 & An-2) and Landscape 3-card selector', async ({ page }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await expect(page.getByTestId('screen-hangar')).toBeVisible();
    await waitForRenderedFrames(page, 6);

    const initialState = await page.evaluate(() => ({
      state: window.__lowHorizon?.getState(),
      selection: window.__lowHorizon?.getSelection(),
      stats: window.__lowHorizon?.getPowerStats(),
    }));
    expect(initialState.state).toBe('HANGAR');
    expect(initialState.selection?.aircraftId).toBe('mig29');
    expect(initialState.stats?.triangles ?? 0).toBeGreaterThan(100);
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

  test('All 6 aircraft × landscape combinations: Chase + Cockpit + HUDs + zero errors', async ({
    page,
  }) => {
    test.setTimeout(120_000);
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
      await waitForRenderedFrames(page, 12);

      const flightInfo = await page.evaluate(() => ({
        flight: window.__lowHorizon?.getFlightState(),
        settings: window.__lowHorizon?.getSettings(),
        stats: window.__lowHorizon?.getPowerStats(),
      }));

      expect(flightInfo.flight).not.toBeNull();
      expect(flightInfo.flight!.position.z, `${combo.aircraft}/${combo.biome} forward motion`).toBeLessThan(-1);
      expect(flightInfo.flight!.agl, `${combo.aircraft}/${combo.biome} safe AGL`).toBeGreaterThan(20);
      expect(flightInfo.settings?.cameraMode).toBe('chase');
      expect(flightInfo.stats?.drawCalls ?? 0).toBeGreaterThan(0);
      expect(flightInfo.stats?.drawCalls ?? 999).toBeLessThanOrEqual(120);

      // Verify era-specific HUD visibility
      if (combo.aircraft === 'mig29') {
        await expect(page.getByTestId('hud-mig29')).toBeVisible();
        await expect(page.getByTestId('hud-an2')).toBeHidden();
      } else {
        await expect(page.getByTestId('hud-an2')).toBeVisible();
        await expect(page.getByTestId('hud-mig29')).toBeHidden();
      }

      // Verify no HUD overlap or clipping at 1280x720
      await assertHudLayoutClean(page, combo.aircraft);

      // Capture Chase view screenshot
      await maybeShot(page, `04-chase-${combo.aircraft}-${combo.biome}.png`);

      // Toggle Cockpit view via keyboard 'C'
      await page.keyboard.press('KeyC');
      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getSettings().cameraMode))
        .toBe('cockpit');
      await waitForRenderedFrames(page, 5);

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

  test('Pause menu (P/Esc): Eco Mode, Invert Pitch, Controls ref, Resume, Restart, Hangar', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await page.getByTestId('aircraft-card-mig29').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-european-city').click();
    await page.getByTestId('btn-launch-flight').click();
    await waitForRenderedFrames(page, 8);

    // Default pitch check: W = nose up (pitch > 0)
    await page.keyboard.down('KeyW');
    await waitForRenderedFrames(page, 10);
    const pitchDefault = await page.evaluate(
      () => window.__lowHorizon?.getFlightState()?.pitch ?? 0,
    );
    await page.keyboard.up('KeyW');
    expect(pitchDefault, 'Default W should pitch nose UP (> 0)').toBeGreaterThan(0.05);

    // Pause with Escape
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('modal-pause')).toBeVisible();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('PAUSED');

    // Verify Controls reference and accurate Invert Pitch hint are present
    await expect(page.getByTestId('modal-pause')).toContainText('Pitch');
    await expect(page.getByTestId('modal-pause')).toContainText('default: W/↑ nose up');
    await expect(page.getByTestId('modal-pause')).toContainText('Bank & Turn');
    await expect(page.getByTestId('modal-pause')).toContainText('Throttle');

    await maybeShot(page, '06-pause-modal.png');

    // Toggle Eco Mode on
    await page.getByTestId('toggle-power-eco').click();
    expect(await page.evaluate(() => window.__lowHorizon?.getSettings().powerMode)).toBe('eco');
    expect(await page.evaluate(() => window.__lowHorizon?.getPowerStats().mode)).toBe('eco');

    // Toggle Invert Pitch on
    await page.getByTestId('toggle-invert-pitch').click();
    expect(await page.evaluate(() => window.__lowHorizon?.getSettings().invertPitch)).toBe(true);

    // Resume via button
    await page.getByTestId('btn-resume').click();
    await expect(page.getByTestId('modal-pause')).toBeHidden();
    expect(await page.evaluate(() => window.__lowHorizon?.getState())).toBe('FLYING');

    // Verify Inverted pitch: holding W now pitches nose DOWN (< -0.02)
    await page.keyboard.down('KeyW');
    await expect
      .poll(
        () => page.evaluate(() => window.__lowHorizon?.getFlightState()?.pitch ?? 0),
        { timeout: 10_000, message: 'Inverted W should pitch nose DOWN (< -0.02)' },
      )
      .toBeLessThan(-0.02);
    await page.keyboard.up('KeyW');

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

  test('Crash overlay & recovery: Rewind ~5s (Space) and Restart (R)', async ({ page }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);
    await page.goto('/');

    await page.getByTestId('aircraft-card-an2').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-siberian-tundra').click();
    await page.getByTestId('btn-launch-flight').click();

    // Fly forward for ~20 frames to populate rewind buffer
    await waitForRenderedFrames(page, 20);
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
    expect(postRewind!.agl, 'Rewind must restore safe >=25m clearance').toBeGreaterThanOrEqual(24);
    expect(postRewind!.pitch, 'Rewind must restore non-diving attitude').toBeGreaterThanOrEqual(0);

    // Advance then crash again and test Restart via 'R'
    await waitForRenderedFrames(page, 15);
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
});
