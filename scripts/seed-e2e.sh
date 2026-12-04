#!/usr/bin/env bash
# Apply GreptimeDB e2e seed SQL one statement at a time.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
URL="${GREPTIME_URL:-http://localhost:4000/v1/sql}"
SQL_FILE="${1:-$ROOT/tests/fixtures/seed.sql}"

if [[ ! -f "$SQL_FILE" ]]; then
  echo "Seed file not found: $SQL_FILE" >&2
  exit 1
fi

python3 - "$URL" "$SQL_FILE" <<'PY'
import json, sys, urllib.parse, urllib.request

url, path = sys.argv[1], sys.argv[2]
raw = open(path, encoding="utf-8").read()
parts = []
buf = []
for line in raw.splitlines():
    stripped = line.strip()
    if stripped.startswith("--"):
        continue
    if "--" in line:
        line = line.split("--", 1)[0]
    buf.append(line)
    if ";" in line:
        stmt = "\n".join(buf).split(";", 1)[0].strip()
        buf = []
        if stmt:
            parts.append(stmt)

print(f"Seeding GreptimeDB at {url} ({len(parts)} statements)...")
for stmt in parts:
    print("----")
    print(stmt)
    data = urllib.parse.urlencode({"sql": stmt}).encode()
    req = urllib.request.Request(url, data=data, method="POST")
    with urllib.request.urlopen(req) as resp:
        body = resp.read().decode()
    print(body)
    parsed = json.loads(body)
    if isinstance(parsed, dict) and parsed.get("error"):
        raise SystemExit(f"Seed statement failed: {parsed['error']}")
print("Seed complete.")
PY
