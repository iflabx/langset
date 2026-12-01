# Changelog / 变更日志

This log records user-visible changes and upgrade requirements. `Unreleased` covers changes on `main` since the latest tag. 本页记录用户可见变更和升级事项，`Unreleased` 为最新 Tag 后合入 `main` 的变化。 [升级与排查](docs/runbooks/upgrade-and-troubleshooting.md)

## [Unreleased]

### Changed

- Production Compose now uses a verified immutable `LANGSET_IMAGE`, starts an explicitly configured model Worker, applies restart and graceful-stop policies, and disables the public metrics endpoint and runtime metrics by default. See the [production deployment guide](docs/getting-started.md#生产部署).
- Stable version tags publish a GHCR runtime image with provenance and SBOM for digest-pinned deployments.

## [0.3.0] - 2026-11-30

### Added

- GitHub Actions runs basic checks and selected integration tests for changes to `main`.
- Evaluation CSV exports include the scoring rules frozen for that run and the corresponding verdicts.
- An English quick start, testing and CI guide, self-hosted upgrade runbook, and templates for reporting issues and contributing changes are available from the repository documentation.

### Changed

- The frontend moved to `apps/web/`. The Fastify API and Worker now live in `apps/api/` and `apps/worker/`. A single `npm ci` at the repository root installs all workspaces.
- Dockerfiles and Compose configuration moved to `infra/docker/`, with the existing root entry points retained as symlinks. Explicitly retired routes retain their documented compatibility statuses. [Repository layout](docs/architecture/repository-layout.md)
- The Compose Web healthcheck allows a 90-second startup grace period for database migrations, configurable with `WEB_HEALTH_START_PERIOD`.

### Fixed

- Fixed evaluation Webhook admission on PostgreSQL 16.
- Clear the active job lease when a job is cancelled.

### Upgrading from v0.2.0

Keep the existing PostgreSQL and MinIO data together with the deployment settings and `MODEL_ENCRYPTION_KEY`. Check that the new Compose configuration uses the intended volumes before starting the updated Web service and its database migrations. [Upgrade guide](docs/runbooks/upgrade-and-troubleshooting.md)

## [0.2.0] - 2026-11-26

- Workspace for individual accounts, project invitations, and collaborative drafts.
- Source selection and publication of versioned test datasets, model-assisted processing, and a trial project assistant.
- Evaluations for Dify and LangChain/LangGraph via Agent Server, Langfuse scoring, evaluation comparisons, and regression suites.

[Unreleased]: https://github.com/iflabx/langset/compare/v0.3.0...main
[0.3.0]: https://github.com/iflabx/langset/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/iflabx/langset/tree/v0.2.0
