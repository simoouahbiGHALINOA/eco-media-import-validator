import test from "node:test";
import assert from "node:assert/strict";
import { createAppServer } from "../dist/server.js";
import { MAX_DATA_ROWS, validateCsv } from "../dist/validator.js";

test("validates schedule intervals, IANA time zones, and row diagnostics", () => {
  const result = validateCsv("schedules", [
    "id,title,start_at,end_at,timezone,status",
    "launch,\"Premiere, season one\",2026-12-10T12:00:00Z,2026-12-10T13:00:00Z,America/New_York,scheduled",
    "broken,Title,2026-12-10T13:00:00Z,2026-12-10T12:00:00Z,Not/AZone,scheduled",
  ].join("\n"));
  assert.equal(result.validRows, 1);
  assert.equal(result.invalidRows, 1);
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.field === "end_at" && diagnostic.code === "invalid_interval"));
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.field === "timezone"));
});

test("validates assets and releases with explicit format constraints", () => {
  const checksum = "a".repeat(64);
  const asset = validateCsv("assets", [
    "id,title,kind,uri,checksum,status",
    `asset-1,Poster,image,https://cdn.example.test/poster.png,sha256:${checksum},ready`,
  ].join("\n"));
  assert.equal(asset.validRows, 1);
  const release = validateCsv("releases", [
    "id,title,scheduled_at,asset_ids,status",
    "release-1,Premiere,2026-12-11T12:00:00Z,asset-1;asset-2,published",
    "release-2,Duplicate,2026-12-11T12:00:00Z,asset-1;asset-1,draft",
  ].join("\n"));
  assert.equal(release.validRows, 1);
  assert.ok(release.diagnostics.some((diagnostic) => diagnostic.code === "duplicate_asset_id"));
});

test("rejects malformed, oversized, and over-row-limit CSV input", () => {
  assert.throws(() => validateCsv("assets", 'id,title,kind,uri,checksum,status\n"unterminated'), /unterminated quoted field/);
  assert.throws(() => validateCsv("assets", "x".repeat(1_048_577)), /exceeds 1048576 bytes/);
  const rows = ["id,title,kind,uri,checksum,status"];
  for (let index = 0; index <= MAX_DATA_ROWS; index += 1) rows.push(`a${index},t,image,https://example.test/a,sha256:${"a".repeat(64)},ready`);
  assert.throws(() => validateCsv("assets", rows.join("\n")), /exceeds 5000 data rows/);
});

test("HTTP endpoint returns CSV row diagnostics", async (context) => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const response = await fetch(`http://127.0.0.1:${address.port}/validate/assets`, {
    method: "POST",
    headers: { "content-type": "text/csv" },
    body: "id,title,kind,uri,checksum,status\nbad,Title,image,file:///tmp/x,sha256:abc,unknown",
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.invalidRows, 1);
  assert.ok(result.diagnostics.length >= 2);
});
