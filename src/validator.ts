export const MAX_CSV_BYTES = 1_048_576;
export const MAX_DATA_ROWS = 5_000;
const MAX_COLUMNS = 32;
const MAX_CELL_CHARS = 4_096;

export type ImportKind = "schedules" | "assets" | "releases";
export type Diagnostic = { row: number; field: string; code: string; message: string };
export type ValidatedRow = {
  row: number;
  valid: boolean;
  data?: Record<string, string>;
  diagnostics: Diagnostic[];
};
export type ValidationResult = {
  kind: ImportKind;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  rows: ValidatedRow[];
  diagnostics: Diagnostic[];
};

export class ValidationInputError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = "ValidationInputError";
  }
}

type CsvRecord = { row: number; cells: string[] };
type Schema = { headers: readonly string[]; validate: (values: Record<string, string>, row: number) => Diagnostic[] };

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

function validId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
}

function hasValue(value: string, maxLength: number): boolean {
  return value.trim().length > 0 && value.trim().length <= maxLength;
}

function checkStatus(value: string, allowed: readonly string[], row: number, field: string): Diagnostic[] {
  return allowed.includes(value)
    ? []
    : [{ row, field, code: "invalid_status", message: `must be one of: ${allowed.join(", ")}` }];
}

const schemas: Record<ImportKind, Schema> = {
  schedules: {
    headers: ["id", "title", "start_at", "end_at", "timezone", "status"],
    validate(values, row) {
      const diagnostics: Diagnostic[] = [];
      if (!validId(values.id ?? "")) diagnostics.push({ row, field: "id", code: "invalid_id", message: "must be a 1–80 character identifier" });
      if (!hasValue(values.title ?? "", 160)) diagnostics.push({ row, field: "title", code: "invalid_title", message: "must contain 1–160 characters" });
      if (!isIsoDate(values.start_at ?? "")) diagnostics.push({ row, field: "start_at", code: "invalid_datetime", message: "must be an ISO 8601 date-time with a timezone" });
      if (!isIsoDate(values.end_at ?? "")) diagnostics.push({ row, field: "end_at", code: "invalid_datetime", message: "must be an ISO 8601 date-time with a timezone" });
      const startAt = values.start_at ?? "";
      const endAt = values.end_at ?? "";
      if (isIsoDate(startAt) && isIsoDate(endAt) && Date.parse(endAt) <= Date.parse(startAt)) {
        diagnostics.push({ row, field: "end_at", code: "invalid_interval", message: "must be later than start_at" });
      }
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: values.timezone ?? "" }).format(0);
      } catch {
        diagnostics.push({ row, field: "timezone", code: "invalid_timezone", message: "must be a recognized IANA time zone" });
      }
      diagnostics.push(...checkStatus(values.status ?? "", ["planned", "scheduled", "cancelled"], row, "status"));
      return diagnostics;
    },
  },
  assets: {
    headers: ["id", "title", "kind", "uri", "checksum", "status"],
    validate(values, row) {
      const diagnostics: Diagnostic[] = [];
      if (!validId(values.id ?? "")) diagnostics.push({ row, field: "id", code: "invalid_id", message: "must be a 1–80 character identifier" });
      if (!hasValue(values.title ?? "", 160)) diagnostics.push({ row, field: "title", code: "invalid_title", message: "must contain 1–160 characters" });
      if (!["image", "video", "audio", "document"].includes(values.kind ?? "")) {
        diagnostics.push({ row, field: "kind", code: "invalid_kind", message: "must be image, video, audio, or document" });
      }
      try {
        const url = new URL(values.uri ?? "");
        if (!["https:", "s3:"].includes(url.protocol) || url.username || url.password || !url.hostname) throw new Error("invalid");
      } catch {
        diagnostics.push({ row, field: "uri", code: "invalid_uri", message: "must be an https:// or s3:// asset URI without credentials" });
      }
      if (!/^sha256:[a-f0-9]{64}$/i.test(values.checksum ?? "")) {
        diagnostics.push({ row, field: "checksum", code: "invalid_checksum", message: "must use sha256 followed by 64 hexadecimal characters" });
      }
      diagnostics.push(...checkStatus(values.status ?? "", ["draft", "ready", "archived"], row, "status"));
      return diagnostics;
    },
  },
  releases: {
    headers: ["id", "title", "scheduled_at", "asset_ids", "status"],
    validate(values, row) {
      const diagnostics: Diagnostic[] = [];
      if (!validId(values.id ?? "")) diagnostics.push({ row, field: "id", code: "invalid_id", message: "must be a 1–80 character identifier" });
      if (!hasValue(values.title ?? "", 160)) diagnostics.push({ row, field: "title", code: "invalid_title", message: "must contain 1–160 characters" });
      if (!isIsoDate(values.scheduled_at ?? "")) {
        diagnostics.push({ row, field: "scheduled_at", code: "invalid_datetime", message: "must be an ISO 8601 date-time with a timezone" });
      }
      const assets = (values.asset_ids ?? "").split(";").map((assetId) => assetId.trim()).filter(Boolean);
      if (assets.length === 0 || assets.length > 100 || assets.some((assetId) => !validId(assetId))) {
        diagnostics.push({ row, field: "asset_ids", code: "invalid_asset_ids", message: "must contain 1–100 valid identifiers separated by semicolons" });
      } else if (new Set(assets).size !== assets.length) {
        diagnostics.push({ row, field: "asset_ids", code: "duplicate_asset_id", message: "asset identifiers must be unique" });
      }
      diagnostics.push(...checkStatus(values.status ?? "", ["draft", "scheduled", "published", "withdrawn"], row, "status"));
      return diagnostics;
    },
  },
};

function parseRecords(csv: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let afterQuote = false;
  let row = 1;
  let recordRow = 1;

  const finishCell = () => {
    if (cell.length > MAX_CELL_CHARS) throw new ValidationInputError(`row ${recordRow}: cell exceeds ${MAX_CELL_CHARS} characters`);
    cells.push(cell);
    cell = "";
    afterQuote = false;
    if (cells.length > MAX_COLUMNS) throw new ValidationInputError(`row ${recordRow}: exceeds ${MAX_COLUMNS} columns`);
  };
  const finishRecord = () => {
    finishCell();
    if (cells.some((value) => value.trim() !== "")) {
      records.push({ row: recordRow, cells });
      if (records.length > MAX_DATA_ROWS + 1) throw new ValidationInputError(`CSV exceeds ${MAX_DATA_ROWS} data rows`, 413);
    }
    cells = [];
    row += 1;
    recordRow = row;
  };

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index] ?? "";
    if (quoted) {
      if (character === '"') {
        if (csv[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        cell += character;
        if (character === "\n") row += 1;
      }
      continue;
    }
    if (character === "," ) {
      finishCell();
    } else if (character === "\n") {
      finishRecord();
    } else if (character === "\r") {
      if (csv[index + 1] === "\n") index += 1;
      finishRecord();
    } else if (character === '"') {
      if (cell.length !== 0 || afterQuote) {
        throw new ValidationInputError(`row ${row}: quote must begin a CSV field`);
      }
      quoted = true;
    } else if (afterQuote && character !== " " && character !== "\t") {
      throw new ValidationInputError(`row ${row}: unexpected character after a quoted field`);
    } else {
      cell += character;
    }
  }
  if (quoted) throw new ValidationInputError(`row ${recordRow}: unterminated quoted field`);
  if (cell.length > 0 || cells.length > 0 || afterQuote) finishRecord();
  return records;
}

export function validateCsv(kind: ImportKind, csv: string): ValidationResult {
  if (Buffer.byteLength(csv, "utf8") > MAX_CSV_BYTES) {
    throw new ValidationInputError(`CSV exceeds ${MAX_CSV_BYTES} bytes`, 413);
  }
  const records = parseRecords(csv.replace(/^\uFEFF/, ""));
  const schema = schemas[kind];
  const header = records[0];
  if (!header) {
    return {
      kind,
      totalRows: 0,
      validRows: 0,
      invalidRows: 0,
      rows: [],
      diagnostics: [{ row: 1, field: "header", code: "missing_header", message: "CSV must include a header row" }],
    };
  }

  const names = header.cells.map((name) => name.trim().toLowerCase());
  const headerDiagnostics: Diagnostic[] = [];
  for (const required of schema.headers) {
    if (!names.includes(required)) {
      headerDiagnostics.push({ row: header.row, field: required, code: "missing_column", message: `required column '${required}' is missing` });
    }
  }
  for (const name of names) {
    if (!schema.headers.includes(name)) {
      headerDiagnostics.push({ row: header.row, field: name || "header", code: "unknown_column", message: `column '${name}' is not supported` });
    }
    if (names.indexOf(name) !== names.lastIndexOf(name)) {
      headerDiagnostics.push({ row: header.row, field: name, code: "duplicate_column", message: `column '${name}' is duplicated` });
    }
  }
  if (headerDiagnostics.length > 0) {
    return {
      kind,
      totalRows: Math.max(0, records.length - 1),
      validRows: 0,
      invalidRows: Math.max(0, records.length - 1),
      rows: [],
      diagnostics: headerDiagnostics,
    };
  }

  const rows: ValidatedRow[] = records.slice(1).map((record) => {
    const diagnostics: Diagnostic[] = [];
    if (record.cells.length !== names.length) {
      diagnostics.push({
        row: record.row,
        field: "row",
        code: "column_count",
        message: `expected ${names.length} columns but found ${record.cells.length}`,
      });
    }
    const values: Record<string, string> = {};
    names.forEach((name, index) => {
      values[name] = (record.cells[index] ?? "").trim();
    });
    diagnostics.push(...schema.validate(values, record.row));
    return diagnostics.length
      ? { row: record.row, valid: false, diagnostics }
      : { row: record.row, valid: true, data: values, diagnostics };
  });
  const allDiagnostics = rows.flatMap((result) => result.diagnostics);
  const validRows = rows.filter((result) => result.valid).length;
  return {
    kind,
    totalRows: rows.length,
    validRows,
    invalidRows: rows.length - validRows,
    rows,
    diagnostics: allDiagnostics,
  };
}
