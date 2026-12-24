# Security policy

Clockwork Orchestrator runs local AI models that can edit files and run
commands in folders you choose, so security reports are welcome.

## Reporting a vulnerability

Please report privately through
[GitHub Security Advisories](https://github.com/Andreas-Erick/clockwork-orchestrator/security/advisories/new)
rather than a public issue. Include steps to reproduce and the version
or commit you tested. You can expect a first reply within a week.

## Threat model in brief

- **Browser and local processes:** the server binds to loopback and
  checks Host, Origin and `Sec-Fetch-Site` on every request, plus a
  token ([ADR-0001](docs/adr/0001-loopback-server-with-defence-in-depth.md)).
- **Prompt injection through files the model reads:** every mutating
  tool call waits for human approval with an exact diff or argv
  ([ADR-0004](docs/adr/0004-human-approval-gate-for-mutating-tools.md)).
- **Model-written code:** runs in a permission-locked child process
  with no filesystem, process or network access
  ([ADR-0003](docs/adr/0003-sandboxed-compute-in-a-permission-locked-process.md)).
- **Approved commands:** run as the user on the PC by default. A folder
  can run them in a Docker container instead, which sees only that
  folder and has no internet by default
  ([ADR-0034](docs/adr/0034-commands-in-a-container.md)). A command you
  allow internet can also reach services on your PC and local network,
  and can send out any file in the folder, including a `.env`.
- **Paths:** resolved with `realpath` inside the workspace root;
  UNC paths, NTFS streams, device names and junction escapes are
  rejected, and credential files are never read or indexed.

Out of scope: attacks that already require control of the user's
account, and MCP servers or engines the user deliberately configures.
