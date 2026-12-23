# 0032. Skills are text the user reads, keeps and switches on

Date: 2026-12-23. Status: accepted.

## Context

People share instructions for AI models as folders with a `SKILL.md` file. The app should be able to use them, and let users write their own. Two things make this different on a local model. Its context is small, so a long skill pushes out the conversation. And a small model follows hidden instructions in an imported skill as readily as the useful ones. The sources are in `docs/research/skills-research.md`.

## Decision

- **A skill is a copy in the app's database.** The import shows the whole text first. A changed folder does nothing until it is imported again, and then the changes are shown before they replace the old text.
- **The user switches it on, per chat.** The model never picks one. The skill stays on in that chat until it is turned off, and the receipt of each answer names the skill and its version.
- **Only text.** Scripts are never copied or run. Linked text files can be included, and only their names are listed otherwise. Tools a skill asks for are not granted. Lines that seem to need files, the web or commands are pointed out.
- **Never cut.** Above 2,500 tokens the app warns, above 5,000 it refuses. A skill that takes more than 35% of the model's context is left out of that answer, with a notice.
- **After the document, not before it.** With a document attached, the skill goes along with the question, so the engine can reuse its reading of the document.
- **Off where it could leak.** Imported skills are refused in sensitive folders, and all skills are refused with cloud models.
- **Measured, not assumed.** "Compare app versions" can run the same test cases with and without a skill.

## Consequences

- Skills written for coding agents often need files or commands. They can be imported, but those parts do nothing.
- Only one skill can be on at a time.
- Skills don't reach delegated tasks. Those steps have tools, so an untrusted skill could do more harm there.
