/**
 * Unit tests for #237 [LIV-06]: Chrome layout measurement, DIP rounding, Stage/Theatre/Compact
 * layout reports, out-of-order seq protection, and persisted layout settings.
 */
import assert from 'node:assert/strict';
import { parseLayoutReport, roundRect, isUsableTileRect, tileZoomFactor } from '../src/main/grid_layout.js';
import { DEFAULT_SETTINGS } from '../src/infrastructure/settings.js';

console.log('--- Testing #237 [LIV-06]: Layout & DPI Architecture ---');

// 1. roundRect eliminates 1px seams at fractional DPI (1.5x, 1.25x)
{
  const left = roundRect({ x: 0, y: 88.4, width: 400.4, height: 600.3 });
  const right = roundRect({ x: 400.4, y: 88.4, width: 400.4, height: 600.3 });
  assert.strictEqual(left.x + left.width, right.x, 'Adjacent fractional rects must touch cleanly with 0px seam');
}

// 2. parseLayoutReport accepts stage/theatre/compact/grid and rejects stale/out-of-order seq
{
  const r1 = parseLayoutReport({ seq: 5, dpr: 1.5, mode: 'stage', viewport: { x: 0, y: 86, width: 920, height: 680 }, tiles: [] }, 0);
  assert.ok(r1);
  assert.strictEqual(r1.dpr, 1.5);
  assert.strictEqual(r1.mode, 'stage');

  const stale = parseLayoutReport({ seq: 5, dpr: 1.5, mode: 'compact', viewport: { x: 0, y: 86, width: 500, height: 400 }, tiles: [] }, 5);
  assert.strictEqual(stale, null, 'Duplicate or older seq must be dropped');

  const compact = parseLayoutReport({ seq: 6, dpr: 1.5, mode: 'compact', viewport: { x: 0, y: 86, width: 850, height: 420 }, tiles: [] }, 5);
  assert.ok(compact && compact.mode === 'compact');
}

// 3. Tile bounds clamping & zoom factor floor
{
  assert.strictEqual(isUsableTileRect({ x: 0, y: 0, width: 100, height: 100 }, { width: 800, height: 600 }), true);
  assert.strictEqual(isUsableTileRect({ x: 750, y: 0, width: 100, height: 100 }, { width: 800, height: 600 }), false);
  assert.strictEqual(tileZoomFactor(200, 1280), 0.25, 'Zoom never drops below 0.25');
  assert.strictEqual(tileZoomFactor(1400, 1280), 1, 'Zoom never exceeds 1.0');
}

// 4. Default persisted layout settings exist
{
  assert.strictEqual(DEFAULT_SETTINGS.layoutMode, 'stage');
  assert.strictEqual(DEFAULT_SETTINGS.drawerWidth, 340);
}

console.log('✓ All #237 Layout & DPI tests passed!');
