# Quick start

[Project overview](../README.md) · [完整配置（中文）](getting-started.md)

This guide starts a new local instance with Docker Engine and Docker Compose v2. The production overlay additionally requires Compose v2.24 or newer. The first build needs access to container registries and npm, and the credential examples use OpenSSL. If you already run LangSet, use the [upgrade guide](runbooks/upgrade-and-troubleshooting.md).

## Configure a local instance

Clone the repository and run the following commands from its root. For a specific version, check out its tag or commit and follow the setup instructions from that revision.

```bash
git clone https://github.com/iflabx/langset.git
cd langset
umask 077
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Fill in `.env` with the first value as `POSTGRES_PASSWORD` and the second as `MINIO_SECRET_KEY`. With the default database user and name, set `DATABASE_URL` to `postgresql://langset:<POSTGRES_PASSWORD>@postgres:5432/langset`, substituting the actual password without angle brackets. Keep `MINIO_ACCESS_KEY` and the local bind address from the example.

The default stack runs Web, an ordinary Worker, PostgreSQL, and MinIO. It binds Web to loopback and uses fixed default volume names. Choose distinct resource names with an override before running another instance on the same Docker host. [Compose configuration](../infra/docker/compose.yaml) · [Production override template](../compose.production.example.yaml)

## Start LangSet

```bash
export GIT_SHA=$(git rev-parse HEAD)
docker compose -f compose.yaml config --quiet
docker compose -f compose.yaml up -d --build
docker compose -f compose.yaml ps
curl -fsS http://127.0.0.1:3000/health/ready
```

Web runs database migrations before it serves requests. When the readiness endpoint returns HTTP 200, open [LangSet on localhost](http://127.0.0.1:3000) and create the first administrator. Sign in with the email and password you just set.

Use the separate model Worker and a shared encryption key to run model-processing tasks. Evaluation connections also need an encryption key and deployment-specific network access. [Model Worker and evaluation setup](getting-started.md)

For a production host, use the production overlay with a verified immutable `LANGSET_IMAGE` digest. It starts both ordinary and model Workers, keeps Web bound to loopback, and disables `/metrics` by default. Set both `METRICS_ENABLED=true` and `RUNTIME_METRICS_ENABLED=true` only for a private monitoring path. Put a TLS reverse proxy in front of Web. [Production deployment](getting-started.md#生产部署)

To remove the local containers while retaining their named volumes, run `docker compose -f compose.yaml down`. For startup failures or queued jobs, see the [troubleshooting guide](runbooks/upgrade-and-troubleshooting.md#故障排查).
