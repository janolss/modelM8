# Contributing to modelM8

Thanks for contributing. This project is a methodology-driven MCP server for [2c8 Modeling Tool](https://www.2c8.com).

## Prerequisites

- **Node.js 26+** (see `engines` in `package.json` and `.nvmrc`)
- A 2c8 MT backend URL + API key for integration testing (optional for unit tests)

```bash
npm ci
cp .env.example .env   # fill TWO_C8_BASE_URL / TWO_C8_API_KEY locally
npm run ci             # typecheck + lint + test
```

## Development

| Command | Purpose |
|---------|---------|
| `npm run dev:http` | HTTP MCP on `127.0.0.1:3000` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | Biome |
| `npm run test` | Vitest |
| `npm run ci` | Same checks as the `ci` job. [Platform packaging and JAIne checks](docs/getting-started.md#local-macos-arm64-linux-x86_64-and-windows-x64-packages) run separately. |

Do not commit `.env`, credentials, or customer/process content under local folders such as `TechSeed-IMS/` or `Inera/`.

## Pull requests

1. Branch from `main`.
2. Keep changes focused; ask before large refactors.
3. Run `npm run ci` locally.
4. Open a PR against `main` (required by branch ruleset). Squash merge is the repo default.
5. Fill in the PR template.

CI must pass before merge.

## Write / delete tools

Destructive or mutating MCP tools are gated:

- `TWO_C8_ALLOW_WRITES=true` — create/update tools plus `delete_canvas_edge`, `delete_canvas_vertex`, `delete_layer` and `delete_breakdown` as corrective edits
- `TWO_C8_ALLOW_DELETES=true` — irreversible delete tools, independently of the write gate
- `TWO_C8_ALLOW_REPOSITORY_DELETE=true` — additionally registers `delete_repository` when deletes are enabled; it requires an explicit lock and exact name confirmation
- By default, lock the intended repository with `lock_write_repository` before mutations; `create_repository` is only allowed while unlocked and normally auto-locks the new repository.
- Writes go directly to the target repository, not a 2c8 Lite draft. Remove obsolete `TWO_C8_WRITE_MODE` settings: `draft` fails at startup; `direct` is accepted only for compatibility.

For read-only use, disable both main gates. Check the [registration table](docs/getting-started.md#write-and-delete-tools). Run `npm run docs:counts` after changing registrations, knowledge files or backend calls and review the generated changes. A new 2c8 call that changes data also needs a row in `src/api/write-operations.ts` naming its target repository; until then the client refuses it and `openapi-coverage.test.ts` fails.

Use a sandbox repository for write tests. Do not enable deletes in shared environments.

## Code style

- TypeScript, ESM (`"type": "module"`)
- Formatting/lint: Biome (`biome.json`)
- Comments in English, aimed at experienced developers

## Security

See [SECURITY.md](SECURITY.md). Never commit secrets.

## License

Contributions are accepted under the [Apache License 2.0](LICENSE).
