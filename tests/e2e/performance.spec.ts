import { expect, test } from '@playwright/test';

type BiomeId = 'european-city' | 'siberian-tundra' | 'northern-levant';

// Emulate HiDPI 2.0 display to genuinely prove DPR clamping (<= 1.25 Balanced, <= 1.0 Eco)
test.use({ deviceScaleFactor: 2 });

test.describe('Low Horizon — Performance & Battery Hygiene', () => {
  test('WebGL powerPreference low-power and DPR caps (Balanced <= 1.25, Eco <= 1.0)', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));

    // Adversarially intercept HTMLCanvasElement.prototype.getContext before app initializes
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      const recorded: Array<{ type: string; attrs: unknown }> = [];
      (window as unknown as { __webglGetContextCalls?: typeof recorded }).__webglGetContextCalls =
        recorded;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        attrs?: unknown,
      ) {
        if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') {
          recorded.push({ type, attrs });
        }
        return orig.apply(this, arguments as unknown as [string, unknown]);
      } as typeof orig;
    });

    await page.goto('/');
    await expect(page.getByTestId('screen-hangar')).toBeVisible();

    const probe = await page.evaluate(() => {
      const calls =
        (window as unknown as {
          __webglGetContextCalls?: Array<{ type: string; attrs?: { powerPreference?: string } }>;
        }).__webglGetContextCalls ?? [];
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
      return {
        rawDpr: window.devicePixelRatio,
        calls,
        canvasWidth: canvas?.width ?? 0,
        canvasClientWidth: canvas?.clientWidth ?? 0,
        stats: window.__lowHorizon?.getPowerStats(),
      };
    });

    expect(probe.rawDpr).toBe(2);
    expect(probe.calls.length, 'Expected WebGL getContext call').toBeGreaterThan(0);
    expect(probe.calls[0]?.attrs?.powerPreference).toBe('low-power');
    expect(probe.stats?.webglPowerPreference).toBe('low-power');

    // Balanced DPR cap <= 1.25 (on 2.0 screen, must clamp to 1.25)
    expect(probe.stats?.mode).toBe('balanced');
    expect(probe.stats?.dpr).toBeLessThanOrEqual(1.25);
    expect(probe.stats?.dpr).toBeCloseTo(1.25, 2);
    expect(probe.canvasWidth).toBeLessThanOrEqual(Math.ceil(probe.canvasClientWidth * 1.25) + 1);

    // Switch to Eco Mode -> DPR cap <= 1.0
    await page.evaluate(() => window.__lowHorizon?.setPowerMode('eco'));
    const ecoProbe = await page.evaluate(() => {
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
      return {
        canvasWidth: canvas?.width ?? 0,
        canvasClientWidth: canvas?.clientWidth ?? 0,
        stats: window.__lowHorizon?.getPowerStats(),
      };
    });

    expect(ecoProbe.stats?.mode).toBe('eco');
    expect(ecoProbe.stats?.targetFps).toBe(30);
    expect(ecoProbe.stats?.dpr).toBeLessThanOrEqual(1.0);
    expect(ecoProbe.stats?.dpr).toBeCloseTo(1.0, 2);
    expect(ecoProbe.canvasWidth).toBeLessThanOrEqual(ecoProbe.canvasClientWidth + 1);

    console.log(
      `[PERF] DPR & PowerPref: rawDpr=${probe.rawDpr}, balancedDpr=${probe.stats?.dpr}, ecoDpr=${ecoProbe.stats?.dpr}, powerPref=${probe.calls[0]?.attrs?.powerPreference}`,
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Draw calls <= 120 across all 3 landscapes (Balanced & Eco density reduction)', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto('/');

    const biomes: BiomeId[] = ['european-city', 'siberian-tundra', 'northern-levant'];
    const report: Record<
      string,
      { balancedCalls: number; balancedTris: number; ecoCalls: number; ecoTris: number }
    > = {};

    for (const biome of biomes) {
      await page.evaluate(() => window.__lowHorizon?.setPowerMode('balanced'));
      await page.getByTestId('aircraft-card-mig29').click();
      await page.getByTestId('btn-confirm-aircraft').click();
      await page.getByTestId(`biome-card-${biome}`).click();
      await page.getByTestId('btn-launch-flight').click();

      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getState()))
        .toBe('FLYING');

      // Wait several frames in Balanced mode
      const startTicks = await page.evaluate(
        () => window.__lowHorizon?.getPowerStats().rafTicks ?? 0,
      );
      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0))
        .toBeGreaterThanOrEqual(startTicks + 8);

      const balStats = await page.evaluate(() => window.__lowHorizon?.getPowerStats());
      expect(balStats?.drawCalls ?? 0).toBeGreaterThan(0);
      expect(balStats?.drawCalls ?? 999, `${biome} balanced drawCalls`).toBeLessThanOrEqual(120);

      // Switch to Eco mode -> decorative density drops to 60%, triangles drop, draw calls stay <= 120
      await page.evaluate(() => window.__lowHorizon?.setPowerMode('eco'));
      const ecoStart = await page.evaluate(
        () => window.__lowHorizon?.getPowerStats().rafTicks ?? 0,
      );
      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0))
        .toBeGreaterThanOrEqual(ecoStart + 6);

      const ecoStats = await page.evaluate(() => window.__lowHorizon?.getPowerStats());
      expect(ecoStats?.drawCalls ?? 0).toBeGreaterThan(0);
      expect(ecoStats?.drawCalls ?? 999, `${biome} eco drawCalls`).toBeLessThanOrEqual(120);
      expect(ecoStats?.dpr ?? 9).toBeLessThanOrEqual(1.0);

      report[biome] = {
        balancedCalls: balStats!.drawCalls,
        balancedTris: balStats!.triangles,
        ecoCalls: ecoStats!.drawCalls,
        ecoTris: ecoStats!.triangles,
      };

      // Return to hangar
      await page.keyboard.press('KeyP');
      await page.getByTestId('btn-return-hangar').click();
      await expect(page.getByTestId('screen-hangar')).toBeVisible();
    }

    console.log('[PERF] Draw calls per biome:', JSON.stringify(report));
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Eco Mode 30 FPS cadence and hidden-tab visibilitychange rAF suspend', async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto('/');
    await page.getByTestId('aircraft-card-an2').click();
    await page.getByTestId('btn-confirm-aircraft').click();
    await page.getByTestId('biome-card-european-city').click();
    await page.getByTestId('btn-launch-flight').click();

    await expect
      .poll(() => page.evaluate(() => window.__lowHorizon?.getState()))
      .toBe('FLYING');

    // Enable Eco Mode and sample FPS over ~1.4 s
    await page.evaluate(() => window.__lowHorizon?.setPowerMode('eco'));
    await page.waitForTimeout(1400);

    const ecoSample = await page.evaluate(() => window.__lowHorizon?.getPowerStats());
    expect(ecoSample?.mode).toBe('eco');
    expect(ecoSample?.targetFps).toBe(30);
    expect(ecoSample?.measuredFps ?? 0).toBeGreaterThan(0);
    expect(ecoSample?.measuredFps ?? 999, 'Eco mode must cap rendered FPS near 30').toBeLessThanOrEqual(34);

    // Verify hidden tab suspends rAF and simulation immediately
    const beforeHide = await page.evaluate(() => ({
      rafTicks: window.__lowHorizon?.getPowerStats().rafTicks ?? 0,
      z: window.__lowHorizon?.getFlightState()?.position.z ?? 0,
      suspended: window.__lowHorizon?.getPowerStats().suspended,
    }));
    expect(beforeHide.suspended).toBe(false);

    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    const rightAfterHide = await page.evaluate(() => ({
      state: window.__lowHorizon?.getState(),
      suspended: window.__lowHorizon?.getPowerStats().suspended,
      rafTicks: window.__lowHorizon?.getPowerStats().rafTicks ?? 0,
      z: window.__lowHorizon?.getFlightState()?.position.z ?? 0,
    }));
    expect(rightAfterHide.suspended).toBe(true);
    expect(rightAfterHide.state).toBe('PAUSED');

    // Wait 700 ms while hidden -> zero rAF ticks and zero position drift
    await page.waitForTimeout(700);

    const afterHiddenWait = await page.evaluate(() => ({
      suspended: window.__lowHorizon?.getPowerStats().suspended,
      rafTicks: window.__lowHorizon?.getPowerStats().rafTicks ?? 0,
      z: window.__lowHorizon?.getFlightState()?.position.z ?? 0,
    }));
    expect(afterHiddenWait.suspended).toBe(true);
    expect(afterHiddenWait.rafTicks, 'Zero rAF ticks allowed while tab hidden').toBe(
      rightAfterHide.rafTicks,
    );
    expect(afterHiddenWait.z, 'Zero simulation drift while tab hidden').toBe(rightAfterHide.z);

    // Restore visibility and resume
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await page.getByTestId('btn-resume').click();
    await expect
      .poll(() => page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0))
      .toBeGreaterThan(afterHiddenWait.rafTicks + 4);

    const afterResume = await page.evaluate(() => window.__lowHorizon?.getPowerStats());
    expect(afterResume?.suspended).toBe(false);

    console.log(
      `[PERF] Eco & Hidden-Tab: ecoMeasuredFps=${ecoSample?.measuredFps} (target=${ecoSample?.targetFps}), hiddenDeltaRaf=${afterHiddenWait.rafTicks - rightAfterHide.rafTicks}, resumedRafTicks=${afterResume?.rafTicks}`,
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
