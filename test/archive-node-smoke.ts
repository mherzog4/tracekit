import { applyAtifPreviews, readAtifTarZst, writeAtifTarZst } from "../dist/index.js";

const jsonl = [
  '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
  '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
  `{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"agent","content":[{"type":"text","text":${JSON.stringify("x".repeat(20_000))}}]}}`,
  "",
].join("\n");

const preview = applyAtifPreviews(jsonl, { archiveBlobs: true });
if (preview.blobs.length === 0) {
  throw new Error("expected blob offload");
}
const archive = writeAtifTarZst(preview.jsonl, preview.blobs);
const roundTrip = readAtifTarZst(archive);
if (!roundTrip.jsonl.includes("ATIF-v2.0")) {
  throw new Error("archive jsonl missing header");
}
if (roundTrip.blobs.size === 0) {
  throw new Error("expected archived blobs");
}
console.log("archive node smoke ok");
