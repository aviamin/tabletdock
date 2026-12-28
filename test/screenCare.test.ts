import { describe, expect, it } from 'vitest';
import { DRIFT, driftOffset, inScreenOff } from '../web/src/desk/screenCare';

const at = (h: number, m: number) => new Date(2026, 10, 25, h, m);

describe('screen care', () => {
  it('drift changes every 10 minutes', () => {
    expect(driftOffset(at(13, 0))).toEqual(DRIFT[(78) % 5]);
    expect(driftOffset(at(13, 9))).toEqual(driftOffset(at(13, 0)));
    expect(driftOffset(at(13, 10))).not.toEqual(driftOffset(at(13, 9)));
    expect(driftOffset(at(0, 0))).toEqual([0, 0]);
    expect(driftOffset(at(0, 10))).toEqual([6, -4]);
    expect(driftOffset(at(0, 50))).toEqual([0, 0]); // wraps after five steps
    expect(DRIFT).toEqual([[0, 0], [6, -4], [-5, 5], [4, 6], [-6, -3]]);
  });

  it('screen-off range past midnight', () => {
    const r = { from: '23:00', to: '06:30' };
    expect(inScreenOff(at(23, 0), r)).toBe(true);
    expect(inScreenOff(at(2, 15), r)).toBe(true);
    expect(inScreenOff(at(6, 29), r)).toBe(true);
    expect(inScreenOff(at(6, 30), r)).toBe(false);
    expect(inScreenOff(at(12, 0), r)).toBe(false);
    expect(inScreenOff(at(22, 59), r)).toBe(false);
    const day = { from: '09:00', to: '17:00' };
    expect(inScreenOff(at(9, 0), day)).toBe(true);
    expect(inScreenOff(at(17, 0), day)).toBe(false);
    expect(inScreenOff(at(12, 0), null)).toBe(false);
    expect(inScreenOff(at(12, 0), { from: '08:00', to: '08:00' })).toBe(false);
  });
});
