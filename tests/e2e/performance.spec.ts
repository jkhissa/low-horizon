import { expect, test } from '@playwright/test';

type BiomeId = 'european-city' | 'siberian-tundra' | 'northern-levant';

// Emulate HiDPI 2.0 display to genuinely prove DPR clamping (<= 1.5 Quality, <= 1.25 Balanced, <= 1.0 Eco)
test.use({ deviceScaleFactor: 2 });

test.describe('Low Horizon v1.1 — 3-Tier Power Modes, Draw Calls & Battery Hygiene', () => {
  test('Default Quality mode (high-performance, DPR <= 1.5), Balanced (<= 1.25), Eco (<= 1.0)', async ({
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

    const qualityProbe = await page.evaluate(() => {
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

    expect(qualityProbe.rawDpr).toBe(2);
    expect(qualityProbe.calls.length, 'Expected WebGL getContext call').toBeGreaterThan(0);
    expect(qualityProbe.calls[0]?.attrs?.powerPreference).toBe('high-performance');
    expect(qualityProbe.stats?.webglPowerPreference).toBe('high-performance');

    // Default Quality DPR cap <= 1.5 (on 2.0 screen, must clamp to 1.5)
    expect(qualityProbe.stats?.mode).toBe('quality');
    expect(qualityProbe.stats?.targetFps).toBe(60);
    expect(qualityProbe.stats?.dpr).toBeLessThanOrEqual(1.5);
    expect(qualityProbe.stats?.dpr).toBeCloseTo(1.5, 2);
    expect(qualityProbe.canvasWidth).toBeLessThanOrEqual(
      Math.ceil(qualityProbe.canvasClientWidth * 1.5) + 1,
    );

    // Switch to Balanced Mode -> DPR cap <= 1.25
    await page.evaluate(() => window.__lowHorizon?.setPowerMode('balanced'));
    const balProbe = await page.evaluate(() => {
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
      return {
        canvasWidth: canvas?.width ?? 0,
        canvasClientWidth: canvas?.clientWidth ?? 0,
        stats: window.__lowHorizon?.getPowerStats(),
      };
    });

    expect(balProbe.stats?.mode).toBe('balanced');
    expect(balProbe.stats?.targetFps).toBe(60);
    expect(balProbe.stats?.dpr).toBeLessThanOrEqual(1.25);
    expect(balProbe.stats?.dpr).toBeCloseTo(1.25, 2);
    expect(balProbe.canvasWidth).toBeLessThanOrEqual(
      Math.ceil(balProbe.canvasClientWidth * 1.25) + 1,
    );

    // Switch to Eco Mode -> DPR cap <= 1.0, 30 FPS target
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
      `[PERF] 3-Tier DPR & PowerPref: rawDpr=${qualityProbe.rawDpr}, qualityDpr=${qualityProbe.stats?.dpr}, balancedDpr=${balProbe.stats?.dpr}, ecoDpr=${ecoProbe.stats?.dpr}, powerPref=${qualityProbe.calls[0]?.attrs?.powerPreference}`,
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Draw calls & triangle density across all 3 landscapes (Quality <= 220 w/ shadows, Balanced/Eco <= 120)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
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
      {
        qualityCalls: number;
        qualityTris: number;
        balancedCalls: number;
        balancedTris: number;
        ecoCalls: number;
        ecoTris: number;
      }
    > = {};

    for (const biome of biomes) {
      await page.evaluate(() => window.__lowHorizon?.setPowerMode('quality'));
      await page.getByTestId('aircraft-card-mig29').click();
      await page.getByTestId('btn-confirm-aircraft').click();
      await page.getByTestId(`biome-card-${biome}`).click();
      await page.getByTestId('btn-launch-flight').click();

      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getState()))
        .toBe('FLYING');

      // 1. Quality mode (shadows enabled, 100% scenic density)
      const qStart = await page.evaluate(
        () => window.__lowHorizon?.getPowerStats().rafTicks ?? 0,
      );
      await expect
        .poll(() => page.evaluate(() => window.__lowHorizon?.getPowerStats().rafTicks ?? 0), {
          timeout: 20_000,
        })
        .toBeGreaterThanOrEqual(qStart + 8);

      // Pause at this exact scenic camera pose for apples-to-apples 3-tier comparison
      await page.keyboard.press('KeyP');
      await expect(page.getByTestId('modal-pause')).toBeVisible();

      const qualStats = await page.evaluate(() => window.__lowHorizon?.getPowerStats());
      expect(qualStats?.mode).toBe('quality');
      expect(qualStats?.drawCalls ?? 0).toBeGreaterThan(0);
      expect(qualStats?.drawCalls ?? 999, `${biome} quality drawCalls`).toBeLessThanOrEqual(220);

      // 2. Balanced mode (shadows disabled, 55% scenic density)
      await page.evaluate(() => window.__lowHorizon?.setPowerMode('balanced'));
      const balStats = await page.evaluate(() => window.__lowHorizon?.getPowerStats());
      expect(balStats?.mode).toBe('balanced');
      expect(balStats?.drawCalls ?? 0).toBeGreaterThan(0);
      expect(balStats?.drawCalls ?? 999, `${biome} balanced drawCalls`).toBeLessThanOrEqual(120);
      expect(
        balStats?.drawCalls ?? 999,
        `${biome} Balanced draw calls must not exceed Quality`,
      ).toBeLessThanOrEqual(qualStats!.drawCalls);
      expect(
        balStats?.triangles ?? Infinity,
        `${biome} Balanced density (55%) must reduce triangles vs Quality`,
      ).toBeLessThan(qualStats!.triangles);

      // 3. Eco mode (shadows disabled, 30% scenic density, 30 FPS cap)
      await page.evaluate(() => window.__lowHorizon?.setPowerMode('eco'));
      const ecoStats = await page.evaluate(() => window.__lowHorizon?.getPowerStats());
      expect(ecoStats?.mode).toBe('eco');
      expect(ecoStats?.drawCalls ?? 0).toBeGreaterThan(0);
      expect(ecoStats?.drawCalls ?? 999, `${biome} eco drawCalls`).toBeLessThanOrEqual(120);
      expect(ecoStats?.dpr ?? 9).toBeLessThanOrEqual(1.0);
      expect(
        ecoStats?.triangles ?? Infinity,
        `${biome} Eco density (30%) must reduce triangles vs Balanced`,
      ).toBeLessThan(balStats!.triangles);

      report[biome] = {
        qualityCalls: qualStats!.drawCalls,
        qualityTris: qualStats!.triangles,
        balancedCalls: balStats!.drawCalls,
        balancedTris: balStats!.triangles,
        ecoCalls: ecoStats!.drawCalls,
        ecoTris: ecoStats!.triangles,
      };

      // Return to hangar (already paused)
      await page.getByTestId('btn-return-hangar').click();
      await expect(page.getByTestId('screen-hangar')).toBeVisible();
    }

    console.log('[PERF] 3-Tier draw calls & triangles per biome:', JSON.stringify(report));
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

    // Enable Eco Mode and sample FPS over ~1.6 s
    await page.evaluate(() => window.__lowHorizon?.setPowerMode('eco'));
    await page.waitForTimeout(1600);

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
