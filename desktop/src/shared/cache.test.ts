// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { clampCacheBudget, DEFAULT_CACHE_BUDGET, isValidCacheBudget, MAX_CACHE_BUDGET, MIN_CACHE_BUDGET } from './cache';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

describe('cache limit rules (Batch 15)', () => {
  it('keeps 0 as Off and the default of 5 GiB', () => {
    expect(clampCacheBudget(0, null)).toEqual({ bytes: 0, clamped: null });
    expect(clampCacheBudget(0, 0)).toEqual({ bytes: 0, clamped: null }); // Off is always possible
    expect(clampCacheBudget(DEFAULT_CACHE_BUDGET, null)).toEqual({ bytes: 5 * GIB, clamped: null });
  });

  it('raises values under 256 MiB and lowers values over 1 TiB, saying why', () => {
    expect(clampCacheBudget(1, null)).toEqual({ bytes: MIN_CACHE_BUDGET, clamped: 'min' });
    expect(clampCacheBudget(255 * MIB, null)).toEqual({ bytes: MIN_CACHE_BUDGET, clamped: 'min' });
    expect(clampCacheBudget(MIN_CACHE_BUDGET, null)).toEqual({ bytes: MIN_CACHE_BUDGET, clamped: null });
    expect(clampCacheBudget(MAX_CACHE_BUDGET, null)).toEqual({ bytes: MAX_CACHE_BUDGET, clamped: null });
    expect(clampCacheBudget(MAX_CACHE_BUDGET + MIB, null)).toEqual({ bytes: MAX_CACHE_BUDGET, clamped: 'max' });
  });

  it('rounds down to whole MiB', () => {
    expect(clampCacheBudget(300 * MIB + 5, null)).toEqual({ bytes: 300 * MIB, clamped: null });
  });

  it('caps at what the drive can hold, and refuses when even 256 MiB does not fit', () => {
    expect(clampCacheBudget(50 * GIB, 30 * GIB + 7)).toEqual({ bytes: 30 * GIB, clamped: 'disk' });
    expect(clampCacheBudget(10 * GIB, 30 * GIB)).toEqual({ bytes: 10 * GIB, clamped: null });
    expect(clampCacheBudget(2 * MAX_CACHE_BUDGET, 4 * MAX_CACHE_BUDGET)).toEqual({ bytes: MAX_CACHE_BUDGET, clamped: 'max' });
    expect(clampCacheBudget(GIB, 100 * MIB)).toBeNull();
    expect(clampCacheBudget(1, 100 * MIB)).toBeNull();
  });

  it('every applied value is a valid budget', () => {
    for (const requested of [0, 1, 1000, 255 * MIB, 256 * MIB, 5 * GIB + 3, MAX_CACHE_BUDGET * 3]) {
      for (const cap of [null, 300 * MIB, 40 * GIB, MAX_CACHE_BUDGET * 2]) {
        const decision = clampCacheBudget(requested, cap);
        if (decision) expect(isValidCacheBudget(decision.bytes)).toBe(true);
      }
    }
    expect(clampCacheBudget(-1, null)).toBeNull();
    expect(clampCacheBudget(Number.NaN, null)).toBeNull();
  });
});
