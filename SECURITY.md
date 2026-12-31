# Security

## Report a vulnerability

Report security issues privately. Do **not** open a public GitHub issue that contains secrets, credentials, personal data, or unredacted session text.

Preferred channel, when enabled: [GitHub private vulnerability reporting](https://github.com/mherzog4/tracekit/security/advisories/new).

Private vulnerability reporting is currently disabled on this repository. Until it is enabled, open a GitHub issue titled `Private security report needed` and omit all sensitive details. A maintainer will follow up with a private channel.

## Redaction leaks

TraceKit redacts reports and exports by default. Automatic redaction does not guarantee removal of every secret. See [PRIVACY.md](PRIVACY.md) for covered categories and limits.

Report a redaction leak when any of the following appear in a default (redacted) report or export:

- API keys, tokens, passwords, private keys, or connection-string credentials
- Email addresses, phone numbers, government ids, or payment card numbers that are not allowlisted placeholders
- Home-directory paths that still identify a user or machine

Include in the private report:

- TraceKit version (`tracekit --version`)
- Command line used, with secret values removed
- Whether `--no-redact` was passed
- The `--check-redaction` JSON output (`rule`, `line`, and `path` only)
- A minimal anonymized fixture that reproduces the leak, if you can share one safely

Do not attach `.tracekit/` stores, raw harness logs, or unredacted exports.

## Local data

`tracekit ingest` writes original, unredacted sessions to `.tracekit/` with private file permissions. Delete that directory when you are done. Do not share or commit it.

## Supported versions

Security fixes land on the latest `main` and the latest published `@tracekit/cli` release.
