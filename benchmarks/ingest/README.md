# Ingest scale benchmark

`bun run benchmark:ingest` generates 200 pi sessions, including 5 large sessions, then runs cold ingest, no-op incremental ingest, and report:

```bash
bun src/cli.ts ingest --path <generated> --out <store> --concurrency 4
node dist/cli.js ingest --path <generated> --out <store> --concurrency 4
./dist/tracekit ingest --path <generated> --out <store> --concurrency 4
```

Memory budget: **512 MiB RSS**. Results are written to `results.json`.
