import { RING_LENGTH, ringArc } from './Ring';

jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Circle: () => null }));

describe('ringArc', () => {
  it('is the share of the circle and never leaves it', () => {
    expect(ringArc(0)).toBe(0);
    expect(ringArc(50)).toBe(RING_LENGTH / 2);
    expect(ringArc(100)).toBe(RING_LENGTH);
    expect(ringArc(-5)).toBe(0);
    expect(ringArc(140)).toBe(RING_LENGTH);
  });
});
