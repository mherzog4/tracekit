# Privacy

TraceKit inspects local coding-agent sessions. Those sessions often contain source code, prompts, file paths, credentials, and personal data.

## Local store

`tracekit ingest` and `tracekit hook` write the original, unredacted sessions to `.tracekit/` (or the directory passed to `--out`), including `index.json`, per-session ATIF files, a private SQLite/FTS5 cache (`index.sqlite`), and hook retry state (`hook-state.json`). Files are created with private permissions (`0700` directories, `0600` files), but the store still contains raw trajectory text.

`tracekit hook` reads one local session and prints a redacted summary. It does not send session data over the network.

The local store is a working cache, not a sanitized export. Do not share `.tracekit/` or commit it.

Delete the store when you no longer need it:

```bash
rm -rf .tracekit
```

If you ingested to another directory, delete that directory instead.

## Exports and reports

`tracekit export`, `tracekit report`, `tracekit hook`, and `tracekit ui` redact by default. Pass `--no-redact` only when you need the raw text and will handle it yourself. The dashboard binds to localhost, requires the access token printed in its URL, and does not send session data to external services.

Default `tracekit report` makes no network calls. `tracekit report --name-clusters` is an explicit opt-in that sends redacted, size-limited cluster summaries to the model endpoint you configure (`--llm-provider`, `--llm-model`, `--llm-endpoint`). Full transcripts are not uploaded. `--no-redact` affects report output only; the naming pass still redacts what it sends. Cached names are stored locally (`<store>/llm-cluster-names.json` for a store directory).

Redaction currently covers:

- Provider tokens and keys, including JWTs, AWS (`AKIA` / `ASIA`), GitHub, Google, Hugging Face, npm, Stripe, OpenAI, and Slack
- Private keys, including truncated PEM blocks
- Connection-URL credentials, bearer/basic auth, and cookie headers
- Assignment-style secrets and every value read from or written to `.env` files
- Email addresses, phone numbers, US SSNs, and payment card numbers
- Home-directory paths on Linux, macOS, Windows, and WSL, including `file://` URLs, URL-encoded paths, usernames with spaces, and Claude Code / pi encoded project directories

Harmless placeholders are left intact, including emails at `example.com`, `example.org`, `example.net`, `example.edu`, `localhost`, `invalid`, and `test`.

Relative paths such as `src/app.ts` are preserved so reports stay useful for diagnosis.

## Check an export before sharing

```bash
tracekit export --in trajectories.atif.jsonl --check-redaction
```

The check is read-only. It prints rule, line, and field path only. It never prints the matched value. A non-zero exit means residual sensitive data is still present.

## Limits

Automatic redaction does not guarantee removal of every secret. Novel token formats, secrets split across fields, screenshots, binary payloads, and values that do not match a documented rule can remain. Review exports before sharing them as evals or training data.
