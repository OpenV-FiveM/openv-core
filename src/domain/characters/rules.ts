/** A real calendar date `YYYY-MM-DD` giving an age (in whole years at `now`) within [minAge, maxAge]. */
export function validDob(dob: string, now: number, minAge: number, maxAge: number): boolean {
  const [year = 0, month = 0, day = 0] = dob.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    return false;
  const today = new Date(now);
  const birthdayPassed = today.getUTCMonth() * 100 + today.getUTCDate() >= (month - 1) * 100 + day;
  const age = today.getUTCFullYear() - year - (birthdayPassed ? 0 : 1);
  return age >= minAge && age <= maxAge;
}

/** Capitalises each part ("o'brien-smith" → "O'Brien-Smith") and keeps inner capitals ("McDonald"). */
export const capitaliseName = (name: string): string =>
  name.trim().replace(/(^|['-])([a-z])/g, (_m, edge: string, letter: string) => edge + letter.toUpperCase());
