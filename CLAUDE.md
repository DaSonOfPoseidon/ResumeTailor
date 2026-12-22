# CLAUDE.md

@AGENTS.md

## Checks

Run all of these before every push (Node 22, plus `pdftotext` from poppler-utils and `prlimit` from util-linux; the API
tests start Postgres through Docker):

```bash
npm run lint && npm run format:check && npm run build && npm test
```

To see the pages while you change them, run the API on port 3000 with `NODE_ENV=development`,
`APP_ORIGIN=http://localhost:4200` and any address as `DEV_ACCESS_EMAIL`, which stands in for Cloudflare Access. Then run
`npm start -w apps/web`.

## Conventions

- Work test-first.
- Look up library APIs on Context7 before using them.
- Comments use `//` in TypeScript and `#` in shell and YAML.
- The design is in `docs/superpowers/specs/`, and the implementation plans are in `docs/superpowers/plans/`.
