# Gateway model drift and rollback

When a drift review finds that a gateway model has drifted, Core opens an Action Center item titled **Review gateway model drift: …**. The phone gets a push saying an action is waiting. Drift alerts also show on Overview and under **Intelligence → Model reviews**. The [contract](../contracts/intelligence-models.md) defines the routes and review policy.

The item asks for no approval. You decide on the Mac and choose one of these:

- **Roll back** to the version the drifted one replaced. The rollback closes the item, citing the rollback event as evidence.
- **Promote** a fixed candidate that passed shadow evaluation. The promotion closes the item the same way.
- **Keep** the current version: reject the item on the phone or the Mac. The alert stays in Model reviews until a later review is stable.

No input or credential beyond the local operator token is needed. Run these commands at the repository root with Core running on `127.0.0.1:4310`. The token is passed through standard input, not the command line.

## Where alerts come from

Core collects verified outcomes every hour and reviews each task weekly when new outcomes arrive ([contract](../contracts/intelligence-models.md#automatic-verified-outcomes)). Today the only source is your filter reviews in the research store, so reviewing triaged research items, including filtered ones, is what keeps the check honest. To collect and review now, without waiting for the hour:

```sh
npm run core:outcomes
```

It prints what each source added (`missing` when the research store does not exist) and any reviews it ran.

## See what drifted

```sh
printf 'header = "Authorization: Bearer %s"\n' "$(cat .dev/core-token)" |
  curl --fail --silent --show-error --config - http://127.0.0.1:4310/v1/intelligence/models
```

Each task shows `drift`, `drift_reasons` and `rollback_to`. If `rollback_to` is null, nothing earlier exists to restore.

## Roll back

Replace `logs.severity` with the task from the item's title. Use reason `drift_alert`, or `owner_decision` when you roll back for another reason.

```sh
printf 'header = "Authorization: Bearer %s"\n' "$(cat .dev/core-token)" |
  curl --fail --silent --show-error --config - -H 'Content-Type: application/json' \
    -d '{"task_type":"logs.severity","reason":"drift_alert"}' \
    http://127.0.0.1:4310/v1/intelligence/models/rollback
```

The reply names the restored and replaced versions. The gateway uses the restored version on its next call. A `409 no_previous_version` changes nothing.

## Promote a candidate

Only a candidate that passed shadow evaluation against the current active version can be promoted. Send `{"task_type": "…", "version": "…"}` to `/v1/intelligence/models/promote` the same way. The worker serves rules version `1` only. Until it serves the promoted version, the gateway defers that task safely.
