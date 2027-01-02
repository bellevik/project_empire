# Managing projects

Register and remove Empire projects from the phone or the Mac ([P05-06](../../tasks/P05-06.md)). Both paths use the same Core rules: the phone through the mobile routes with Touch ID, and the Mac through `./projects.sh` with the operator token in `.dev/core-token`.

## Once, after updating to P05-06

From the repository root:

```sh
npm run core:migrate                 # applies 0023-project-changes.sql (adds columns and a table, removes nothing)
node scripts/always-on.ts install    # restarts the always-on Core so it runs the new code
node scripts/always-on.ts status     # Core job running, health 200
```

Core reports `unavailable` on `/v1/health` until the migration is applied.

## On the Mac

```sh
./projects.sh list
./projects.sh add pour-tones "Pour Tones" game https://play.google.com/store/apps/details?id=...
./projects.sh remove pour-tones
```

- **IDs** are lower case letters and digits joined by single hyphens, at most 63 characters. They cannot be changed later.
- **Kinds** are `app`, `game`, `service`, `content` or `other`.
- **The link** is optional. It must be an `https` address without a user name or password, such as an App Store, Google Play or GitHub page. Quote it when it contains `?`.
- **Removal** first shows what it will do and asks `[y/N]`.

If Core does not answer, the script prints the same command with `--change-id`. Run that to retry: Core recognises the change and never applies it twice.

## On the phone

Open **Projects**. The list shows each project's kind, ID, link host and status.

- **Register a project…** asks for a name, an ID (suggested from the name), a kind and an optional link. Then tap **Register with Touch ID**.
- **Remove…** asks Core what removal would do and shows it. Then tap **Delete with Touch ID** or **Archive with Touch ID**.

Changes need a live connection and a pairing with Touch ID. If a reply is lost, tapping again is safe: the app reuses the same change ID until Core answers.

## Delete or archive

A project with any history is **stopped and archived**, never deleted. History means any of these:
- ledger entries;
- commands;
- credentials;
- lifecycle transitions;
- reports;
- actions;
- any audit record besides its registration.

Archiving walks the lifecycle in one step:
1. It sends a pause command, if the project's manifest accepts one.
2. It moves the project through paused and winding down to archived.
3. It records an archive review in which every obligation (refunds, support, contracts, subscriptions, DNS, credentials and backups) is marked **retained**, with the change as its reference. Empire does not claim any of them is settled. Follow them up yourself where they apply.

The project stays listed as archived. Its money and audit history stay in Core.

A project with **no history**, such as one registered by mistake, is **deleted**. Its registration audit rows go with it. The append-only `empire_core.project_changes` table keeps a snapshot of the project and those rows, with who removed it, from where and when.

If history appears between the preview and the confirmation, Core refuses with `removal_outcome_changed` and nothing happens. Look at the preview again.

An archived project cannot be removed again. While an emergency pause is active, no project can be registered or removed.

## Audit

- `empire_core.project_changes` holds every register and remove, with its change ID, input, outcome (`registered`, `archived` or `deleted`), source (`operator` or `phone`) and time.
- Audit events from the phone use actor `owner-phone` and provenance `core-mobile-touch-id`.
- Audit events from the Mac use actor `local-operator` and provenance `core-registry`.
