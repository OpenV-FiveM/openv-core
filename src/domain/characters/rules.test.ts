import { describe, expect, it } from 'vitest';
import { capitaliseName, validDob } from './rules.ts';

const NOW = Date.UTC(2026, 11, 10);

describe('validDob', () => {
  it('needs a real date', () => {
    expect(validDob('2000-02-30', NOW, 18, 100)).toBe(false);
    expect(validDob('2000-13-01', NOW, 18, 100)).toBe(false);
    expect(validDob('2000-02-29', NOW, 18, 100)).toBe(true);
  });

  it('counts whole years, birthday included', () => {
    expect(validDob('2008-12-10', NOW, 18, 100)).toBe(true);
    expect(validDob('2008-12-11', NOW, 18, 100)).toBe(false);
    expect(validDob('1926-12-10', NOW, 18, 100)).toBe(true);
    expect(validDob('1925-12-10', NOW, 18, 100)).toBe(false);
  });
});

describe('capitaliseName', () => {
  it('capitalises parts and keeps inner capitals', () => {
    expect(capitaliseName("o'brien-smith")).toBe("O'Brien-Smith");
    expect(capitaliseName('McDonald')).toBe('McDonald');
  });
});
