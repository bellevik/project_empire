# Local development on the Mac mini

Run commands from the repository root. Start the installed Docker Desktop app and use its `desktop-linux` context. This setup uses Docker Engine 28 or newer for loopback port publishing, Compose v5, Node.js 24.24.0 from [.nvmrc](../../.nvmrc), and the official PostgreSQL 17.12 Alpine image. The gateway worker runs with Python 3.11. The database is on its own Compose network and uses one CPU, at most 512 MiB of memory, and rotated logs. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing) · [Node.js LTS release](https://nodejs.org/en/blog/release/v24.24.0) · [PostgreSQL support policy](https://www.postgresql.org/support/versioning/)

## Select the Node.js version

Run `nvm install` and `nvm use` to select the version in the repository. On the Mac mini used for initial setup, the verified official archive is also available locally. Run `export PATH="$PWD/.dev/node-v24.24.0-darwin-arm64/bin:$PATH"` from the repository root to use it for the current shell.

## Start PostgreSQL

Create the local password on first setup. Keep the existing file when revisiting a populated development database.

```sh
mkdir -p .dev
if [ ! -e .dev/postgres-password ]; then
  (umask 077; set -C; openssl rand -hex 32 > .dev/postgres-password)
fi
test -s .dev/postgres-password
```

The password file is ignored by Git and mounted as a Compose secret. Use database and user `empire_dev` at `127.0.0.1:55432`. The app and migrations should read the development password from the local file or a caller-provided secret. Use synthetic data.

```sh
docker --context desktop-linux compose config --quiet
docker --context desktop-linux compose up -d --wait --wait-timeout 60 db
docker --context desktop-linux compose port db 5432
docker --context desktop-linux compose ps db
```

Expect `127.0.0.1:55432` and a healthy container. The health check executes a password-authenticated TCP query. The database uses its own named volume. PostgreSQL applies the password at initialization, so changing the file alone will make the health check fail on subsequent runs with the existing volume.

## Stop PostgreSQL

```sh
docker --context desktop-linux compose stop db
```

Stopping releases the host port and preserves the volume. There is no container restart policy. Start the database explicitly before the next development session.

## If the public image pull stalls

The image is public. If Docker's configured credential helper blocks the initial pull, use an empty CLI configuration for that one download while keeping the same local Docker Desktop engine.

```sh
mkdir -p .dev/docker-anonymous
socket=$(docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}')
image=$(docker --context desktop-linux compose config --images)
docker --config .dev/docker-anonymous --host "$socket" pull "$image"
docker --context desktop-linux compose up -d --pull never --wait --wait-timeout 60 db
```
