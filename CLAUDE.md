# CLAUDE.md

@AGENTS.md

## Checks

Run all of these before every push (Node 22; the API tests start Postgres through Docker):

```bash
npm run lint && npm run format:check && npm run build && npm test
```

## Conventions

- Work test-first.
- Look up library APIs on Context7 before using them.
- Comments use `//` in TypeScript and `#` in shell and YAML.
- The design is in `docs/superpowers/specs/`, and the implementation plans are in `docs/superpowers/plans/`.
