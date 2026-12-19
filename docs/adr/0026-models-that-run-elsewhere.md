# 0026. Models that run on Ollama's servers are refused by default

Date: 2026-12-19. Status: accepted.

## Context

Ollama can run models on its own servers through the same local address. They are listed and called like installed models, with a stub of a few hundred bytes on disk. The app could not tell them apart. Choices that take the smallest model, such as the one that reads scanned pages, would have picked one first. The README and ADR-0009 promise that files and email stay on this PC.

## Decision

- The Ollama provider marks a model as remote when the model list gives a `remote_host` or `remote_model`, or when its name ends in `cloud`.
- The provider refuses every request for a remote model before anything is sent, unless the request says `allowRemote`. Only chat sets that, and only for a model the user picked. An unknown name is looked up first; if the lookup fails, the request fails.
- Chat refuses a remote model when a document or folder is attached, or when the conversation used a document, folder or email before. The mailbox and the examples from edited drafts are left out.
- Remote models are never an automatic choice: not the main or fast model, not for search, page reading or grading.
- When the app starts Ollama it sets `OLLAMA_NO_CLOUD=1`. A value the user set wins.

## Consequences

- A new feature that calls a model is local-only without doing anything.
- Tasks, research, edits and benches can't use cloud models at all.
- Text the user pastes into a plain chat does go to Ollama's servers if they pick a cloud model. The model list and the start page say so.
- Other engines (LM Studio, an OpenAI-compatible address) don't say where a model runs. Pointing one at a remote address is still the user's own decision.
