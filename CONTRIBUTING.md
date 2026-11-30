# Contributing to LangSet

[中文](CONTRIBUTING.zh-CN.md) · [Documentation](docs/README.md)

## Reporting issues

Search existing issues first. See [Support](SUPPORT.md) for usage questions, bug reports, and private security reporting.

For assistant problems, include the ordinary user request and the stage where work stopped: planning, processing, confirmation, saving, or continuation. Distinguish the first error, automatic correction, and any manual intervention. Do not publish model keys, session cookies, private documents, or an entire private conversation.

For evaluation issues, include the target protocol, data format, affected turn, and whether the failure occurred during execution, trace collection, or score retrieval. Use synthetic cases or redacted evidence.

Discuss new behavior through an issue or an existing approved feature ticket. Use the applicable product contract and recorded amendments; research and frozen prototypes alone do not establish current implementation status.

## Development setup

Follow the [quick start](docs/quickstart.en.md) or the [full setup guide](docs/getting-started.md) for accounts, PostgreSQL, MinIO, and the separate model Worker. Install the npm workspaces from the repository root:

```bash
npm ci
```

With the appropriate environment configured, `npm run dev` starts the source Web and ordinary Worker. Model processing additionally needs `WORKER_TASK_GROUP=model npm run dev:worker`. The [frontend guide](apps/web/README.md) covers Vite development and the API proxy.

`npm run build` builds the formal frontend and compiled server. `start:web`, `start:worker`, and `db:migrate` use compiled files; source development uses the corresponding `dev:*` and `db:migrate:dev` commands.

## Checks

Choose checks for the behavior changed:

| Change                        | Relevant checks                                                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Documentation                 | Inspect the final diff and changed links, tables, fences, and examples; run `npm run docs:check`.                                                              |
| Backend logic or APIs         | Focused unit/integration regressions, `npm run typecheck`, `npm run lint`, and an affected build check.                                                        |
| Frontend                      | `npm --workspace @langset/web run typecheck`, a formal frontend build, and focused browser verification where available.                                           |
| Evaluation | Focused tests for request mapping, execution receipts, or score and trace retrieval, depending on the change. Use `npm run test:evaluation-sdk` for changes to the Langfuse SDK contract. |
| Assistant or model processing | Real SDK-path regressions for affected preparation, execution, correction, saving, and recovery; bounded live-model verification only within an agreed budget. |

See [Testing and CI](docs/testing.md) for unit, integration, and browser commands and the checks GitHub runs. Run database and object-storage tests against isolated services. Model tests must preserve previous results and budgets, record actual requests, and distinguish automated tests from observed browser results.

## Pull requests

- Keep the change focused and preserve unrelated work.
- Explain the user-visible result, relevant validation, and remaining limitations.
- Add meaningful regression coverage for behavior changes; update documentation when setup or behavior changes.
- Make frontend changes in `apps/web/`. Reuse its existing components and design tokens. The [frontend guide](apps/web/README.md) links to the historical design references.
- Keep frozen prototypes and historical evidence intact.
- Do not commit credentials, private datasets, database volumes, or generated build output.

Branch, acceptance, merge, push, and release handling follow the [development workflow](docs/agents/development-workflow.md). Detailed repository rules are in [AGENTS.md](AGENTS.md).

## License

By contributing, you agree that your contributions are licensed under [Apache-2.0](LICENSE).

Before publishing, run `npm run security:check` and `npm run docs:check`. Internal tickets and acceptance evidence under `.scratch/` stay local; do not force-add them. Public issues must use redacted reproductions or synthetic fixtures.
