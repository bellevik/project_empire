#!/bin/zsh
set -euo pipefail
unsetopt BG_NICE

cd "${0:A:h}/../.."
results=${1:?Supply an absolute path for benchmark output}
[[ "$results" == /* ]]
mkdir -p "$results"

{
  date -u '+%FT%TZ'
  uname -sm
  sw_vers
  python3 -VV
  memory_pressure -Q
  df -h .
  uptime
} > "$results/host-before.txt"
shasum -a 256 tasks/benchmark/evaluate.py tasks/benchmark/*.tsv tasks/benchmark/protocol.md > "$results/frozen.sha256"

benchmark=(python3 -I -B tasks/benchmark/evaluate.py --min-nice 10)
for provider in rules majority nb centroid; do
  nice -n 10 "${benchmark[@]}" --provider "$provider" > "$results/ordinary-$provider.json"
done

nice -n 10 "${benchmark[@]}" --provider rules --turns 1800000 > "$results/proxy.json" &
proxy=$!
trap 'kill "$proxy" 2>/dev/null || true' EXIT

for provider in rules majority nb centroid; do
  kill -0 "$proxy"
  nice -n 10 "${benchmark[@]}" --provider "$provider" > "$results/loaded-$provider.json"
  kill -0 "$proxy"
done

{
  date -u '+%FT%TZ'
  memory_pressure -Q
  uptime
} > "$results/host-after.txt"
shasum -a 256 -c "$results/frozen.sha256"
