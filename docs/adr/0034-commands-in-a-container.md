# ADR-0034: A folder's commands can run in a container

Status: Accepted · Date: 2026-12-24

## Context

The `shell` tool and a plan's check commands run directly on the PC as
the user. Approval and a 120 s limit protect the user beforehand, but an
approved command can read any of their files and use the internet.
ADR-0003 turned Docker down for `compute_js` because it wasn't on the
target machine and is heavy to require. It is installed now, and here
it is optional.

Goals: an approved command reaches one folder and nothing else, and the
user always sees where it runs. Not goals: running models, the app
itself or `compute_js`/`compute_sql` in Docker, and custom images. It
would be a failure if a command the user expected in a container ever
ran on the PC.

## Options considered

1. **A container per command, through the `docker` program.** Chosen.
   Nothing survives between commands except the folder, and it needs no
   new dependency. It costs container start-up on each command.
2. **One long-lived container per task.** Faster for many commands and
   keeps installed packages, but it needs a lifecycle across restarts
   and cancels, and one command can leave processes for the next.
3. **The Docker HTTP API.** Avoids starting a program, but means writing
   a client for a named pipe and a Unix socket to do the same thing.

## Decision

- Each folder has "Run commands in a container", off by default, with an
  environment: Node 24 or Python 3. It can be changed later, but not
  while a task is working in the folder or a plan for it waits for approval, because the plan's commands were written
  for where they run now.
- Containers get the folder at `/work`, no environment variables from
  the PC, no added privileges, limits on memory and processes, and no
  internet. `.git` is read-only, because a changed hook would later run
  on the PC. The container is removed after the command, and also when
  the command is cancelled or reaches the time limit.
- Internet is allowed per command, with a checkbox on the approval card.
  Check commands normally have no card, so they run without it.
- The approval card says "in a container" or "on this PC".
- Images are downloaded only from a button that the user clicks in
  Project folders. Running a command never downloads one.
- If Docker isn't ready (not installed, not running, set to Windows
  containers or to another computer, or the image is missing), the
  command waits on its approval card with the reason. Approving is
  refused until Docker is ready, and the card stays. A check command in
  that situation gets a card too. There is no fallback to the PC.
- The planner and worker are told that the folder's commands run on
  Linux, so they don't use `cmd /c`.

## Consequences

- A command can still damage files in its own folder, and Revert only
  covers changes made by the file tools. Code it writes there can still
  run on the PC later if the user runs it.
- If the app is ended by force during a command, the container ends by
  itself about 10 s after the time limit.
- Only an existing `.git` at the top of the folder is protected. A
  command can still create one, or change a repository deeper inside.
- A container is a strong barrier but shares a Linux kernel with other
  containers. It isn't a guarantee against a kernel exploit.
- Packages installed on Windows with native parts don't work on Linux.
  Those projects need a separate install.
- Python packages would vanish with the container, so they are kept in
  `.container-python` inside the folder.
- A command that was allowed internet can also reach services on this PC
  (through `host.docker.internal`, checked on Docker Desktop) and the
  local network. The checkbox means all of that, not only websites.
- Each command takes about half a second longer to start (0.4 to 0.7 s
  on the development PC), and asking whether Docker is ready takes
  about as long.
- Docker Desktop uses memory while it runs.
- Tools from MCP servers still run on the PC.
