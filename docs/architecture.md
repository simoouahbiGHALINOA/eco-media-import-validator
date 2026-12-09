# Architecture

The service is a dependency-light Node.js HTTP application with strict TypeScript validation functions separated from transport handling.

## Validation flow

`src/server.ts` accepts one bounded `text/csv` request on a format-specific route. `src/validator.ts` parses CSV quoting, checks the header against a per-domain schema, and applies schedule, asset, or release constraints. Each data row receives a validity flag and zero or more diagnostics; uploads are not persisted.

## Schemas and limits

- **Schedules:** identifier, title, timezone-aware start/end, IANA time zone, and planned/scheduled/cancelled status.
- **Assets:** identifier, title, image/video/audio/document kind, HTTPS or S3 URI, SHA-256 checksum, and draft/ready/archived status.
- **Releases:** identifier, title, timezone-qualified schedule time, unique semicolon-delimited asset identifiers, and release status.
- Request size: 1 MiB maximum; data rows: 5,000; columns: 32; cell length: 4,096 characters.

The test suite covers CSV quoting, domain diagnostics, limits, and HTTP behavior. CI runs ESLint, TypeScript checks, tests, and a production build. The Pages workflow publishes static documentation from `docs/`.
