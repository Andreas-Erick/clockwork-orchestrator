# 0031. The Android app stands alone and runs its own model

Date: 2026-12-23. Status: accepted.

## Context

The app should also be on an Android phone, for using local models there, without the PC. The desktop app is a Node server with SQLite, sandboxed child processes and an engine such as Ollama next to it. None of that runs in an ordinary Android app.

## Decision

- **A separate native app** in `apps/android`, in Kotlin with Jetpack Compose. It shares the name, the mark and the colours with the desktop app, and no code. The web UI is built around the server's API, so putting it in a web view would have meant rewriting the server for the phone.
- **LiteRT-LM runs the model** inside the app. It is maintained by Google, uses the phone's graphics chip, and has ready-made model files. llama.cpp would open up more models, but the app would have to build and maintain the native part itself.
- **Three models**, each tied to an exact version and a SHA-256 checksum. The app recommends one from the phone's memory. The file is checked before it can be used.
- **Android's download service fetches them**, over Wi-Fi only. It carries on when the app is closed and needs no extra permission.
- **The graphics chip first, the processor otherwise.** Some drivers crash the app instead of reporting an error. Attempts are counted, and after two such crashes in a row with a model the app runs it on the processor.
- **Chats stay on the phone.** They are in the app's private database, which is left out of cloud backup and phone-to-phone copies. The internet permission is there for the model download.
- **Long chats lose their oldest part** when the model has no room left for it, and a quarter of the room is always kept for the answer.

## Consequences

- The first version is chat only. Folders, tasks, Gmail and research stay on the PC.
- Phone and PC don't share chats.
- A model on a phone is much smaller than one on the PC, and its answers are weaker.
- The app is installed by hand from an APK signed with the building computer's debug key. A store release would need its own key.
