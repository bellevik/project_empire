// TestFlight builds stop opening 90 days after upload. The archive time comes a little before the upload,
// so this estimate errs early.
const lifetimeDays = 90;
const warningDays = 14;
const day = 86_400_000;
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/Stockholm' });

export type BuildExpiry = { expiresOn: string; daysLeft: number; warn: boolean; message: string };

export function buildExpiry(archivedAt: string | null, buildNumber: string | null, now: number): BuildExpiry | undefined {
  const archived = archivedAt === null ? NaN : Date.parse(archivedAt);
  if (!Number.isFinite(archived)) return undefined;
  const expires = archived + lifetimeDays * day;
  const daysLeft = Math.ceil((expires - now) / day);
  const expiresOn = date.format(new Date(expires));
  const build = buildNumber ? `Build ${buildNumber}` : 'This build';
  return {
    expiresOn, daysLeft, warn: daysLeft <= warningDays,
    message: daysLeft <= 0
      ? `${build} has reached TestFlight’s 90-day limit (about ${expiresOn}). Archive and upload a new build.`
      : `${build} expires in TestFlight about ${expiresOn}, in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}. ` +
        'Archive and upload a new build from the Mac.',
  };
}
