// `scripts/ios.sh testflight-archive` replaces this file in its temporary copy with the archive time and build
// number. Development and simulator builds keep null and show no expiry.
export const buildInfo: { archivedAt: string | null; buildNumber: string | null } = { archivedAt: null, buildNumber: null };
