# ECO Media Import Validator

A strict TypeScript CSV validation API for media schedules, assets, and releases. It parses quoted CSV fields, enforces per-domain schemas, and returns row-numbered diagnostics without persisting or publishing uploaded content.

## Run locally

```powershell
npm ci
npm run build
npm start
```

The service listens on `127.0.0.1:4173` by default. Set `PORT` to change the port.

## Validate a CSV

Submit the CSV bytes as `text/csv` to one of:

- `POST /validate/schedules`
- `POST /validate/assets`
- `POST /validate/releases`

Example:

```powershell
@'
id,title,start_at,end_at,timezone,status
premiere-1,Premiere,2026-12-10T12:00:00Z,2026-12-10T13:00:00Z,America/New_York,scheduled
'@ | Set-Content -Encoding utf8 schedule.csv
curl.exe -H "Content-Type: text/csv" --data-binary "@schedule.csv" http://127.0.0.1:4173/validate/schedules
```

Each response includes valid/invalid row counts and diagnostics with row, field, code, and message. Limits are 1 MiB per CSV, 5,000 data rows, 32 columns, and 4,096 characters per cell. Schedule dates require timezone-qualified ISO 8601 values; assets require HTTPS or S3 URIs and SHA-256 checksums; releases require unique semicolon-separated asset IDs.

## Quality checks

```powershell
npm run lint
npm run check
npm test
npm run build
```

See [architecture](docs/architecture.md) and the [project site](https://simoouahbighalinoa.github.io/eco-media-import-validator/).
