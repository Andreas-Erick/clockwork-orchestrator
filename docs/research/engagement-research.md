# Clockwork Orchestrator: making the app worth coming back to

Date: 2026-12-22. This builds on [`capability-gap-research.md`](capability-gap-research.md) and [`local-intelligence-research.md`](local-intelligence-research.md), which cover how good the answers are. This one asks what makes someone reach for the app at all.

The question: **what would make a user want to use this app more, because it is useful and pleasant, and not because it pulls at them?**

Ground rules:
- Code references are to `main` at `6101b54`. "Present" and "missing" were checked in the code. The app was not run, and no timing in this report was measured on a machine.
- "More" is not a target in itself. For email, success can mean fewer minutes in the app (section 2.4).
- Sources are primary: papers, official docs, source code, first-party changelogs. Section 7 says which papers were read only as abstracts.
- **[vendor]** marks a result or claim from whoever makes the product. **Unverified** marks something that could not be confirmed at its source.
- **Most of the evidence is indirect.** No study was found of one person using a private local assistant over months. Findings about office workers, students or phone users are used as the nearest thing. The evidence column takes this into account.

---

## 1. Executive summary

**The app's best reason to exist is work that is finished before the user arrives, and that is the part that breaks today.** Closing the window ends the app. That stops every schedule. A run that was waiting for approval is marked failed at the next start. Even with the app open, an 08:00 inbox run stops at its first approval, so what waits in the morning is a question and not a result.

Reaching the app is the second problem. A shortcut exists, but nothing in the interface mentions it and it does not put the cursor in the message box.

| # | Recommendation | Expected gain | Evidence | Effort | Helps |
|---|---|---|---|---|---|
| 1 | **Keep scheduled work alive**: stay in the tray when the window closes, offer start at sign-in, never lose a run that waits for approval | High. 2 and 5 depend on it | Strong that it is broken (code) and that the fix is supported (Electron docs). Not tested with users | S | Inbox, research, any scheduled task |
| 2 | **Finish the morning run, then ask once**: proposals are set aside while the run continues, and reviewed together | High | Medium: email time savings in a large trial [vendor]; approval fatigue; batching | M | Inbox |
| 3 | **Make the shortcut land in the message box**, tell people it exists, and accept dropped or pasted files | Medium | Medium, indirect | S | Chat, PDF, writing |
| 4 | **Search inside old chats**, not only their titles | Medium, grows with time | Medium: studies of email, files and web search, not of AI chats | S–M | Research, PDF, writing |
| 5 | **One useful notice per finished run**, and none about not using the app | Medium | Medium | S | Inbox, research |
| 6 | **A plain record of what came of the work**, computed from data already stored | Low as motivation. Needed to judge 1–5 | Weak as motivation | S | All |

S = days, M = 1–2 weeks for one developer.

**Do 1 first.** It is small, it repairs something the app already promises, and 2 and 5 are worth little without it.

**Put no more work into decoration for the sake of use.** The 3D hall can stay as it is. The evidence that looks keep people using a tool is weak and contradictory (section 2.5).

---

## 2. What the evidence says

### 2.1 Why people keep a tool, or drop it

**Usefulness, satisfaction and enjoyment go with the intention to continue.** A meta-analysis of 214 studies (84,343 people in all) supports this, and found enjoyment had a larger effect than trust ([Mishra 2022](https://doi.org/10.1016/j.ijinfomgt.2022.102571)). Another, of 115 studies, ranked satisfaction, attitude and enjoyment among the best predictors ([Franque 2020](https://doi.org/10.1108/INTR-03-2019-0103)). These studies mostly measure what people *say they intend*, in surveys, so they show association and not cause.

**Having access is not enough.** In a randomised trial with over 6,000 workers at 56 firms, just under 40% of those given Microsoft 365 Copilot used it regularly over six months ([2504.11443](https://arxiv.org/abs/2504.11443)) [vendor].

**Assistants are easy to swap.** Card data on 174 million US consumers put yearly retention of paid AI plans at 20–45% depending on the provider, below many other subscriptions. Switching rises around major model releases, and the services look increasingly alike to buyers ([NBER 35953](https://www.nber.org/papers/w35953), working paper, abstract). A local app that is only another chat box will lose to the best model of the month.

**Privacy alone will not bring people back.** In a field experiment at MIT, small obstacles were enough to steer people away from the privacy they said they wanted ([Athey 2017](https://doi.org/10.3386/w23488), abstract). For this app: if the browser tab is quicker to reach, stated preferences won't win.

**The value can outlast novelty when people adapt the tool.** Twelve people used an AI writing workflow for ten sessions over three weeks. Learning it took about four sessions, and perceived usefulness was higher afterwards. The authors credit this mainly to changing the prompts to fit their needs ([2402.09894](https://arxiv.org/abs/2402.09894)). The study is very small and had no control group.

**People forgive an imperfect tool if they can change its output.** After seeing an algorithm make a mistake, people avoid it even when it beats a human ([Dietvorst 2015](https://doi.org/10.1037/xge0000033)). Letting them adjust the result, even slightly, made them more willing to use it ([Dietvorst 2016](https://doi.org/10.1287/mnsc.2016.2643)). Both used forecasting tasks. A conceptual replication is registered ([OSF](https://doi.org/10.17605/osf.io/6vdea)); its result is **Unverified**. The app already has this in *Edit & Approve* and in suggested edits.

### 2.2 Habits: tie the app to an event, not to reminders

Repeating something in the same situation makes it automatic, slowly. In a study of 96 volunteers the time ranged from 18 to 254 days, and missing one day did no real harm ([Lally 2009](https://doi.org/10.1002/ejsp.674)). Data on gym visits and hospital handwashing also show no fixed number: months for one, weeks for the other ([Buyalskaya 2023](https://doi.org/10.1073/pnas.2216115120)).

**Reminders get the action done but get in the way of the habit.** In a four-week study that 96 people completed, reminders kept people going while the behaviour became less automatic than with an everyday event as the cue. Praise messages did not help. The drawback: people relying on an event forgot more often ([Stawarz 2015](https://doi.org/10.1145/2702123.2702230)). The behaviour was reporting lunch by text message, so this carries over only in outline.

For the app this means a result that is there every morning at the same point in the routine. It does not mean "you haven't opened Clockwork today".

### 2.3 Speed: reaching it matters, faster answers matter less than expected

**Small costs shape behaviour.** Lab experiments show that people change how they work over differences of under a second ([Gray 2006](https://doi.org/10.1037/0033-295X.113.3.461), abstract). This supports a direct path to the message box. It does not say how much more often the app would be used.

**A faster first word is not clearly better.** In an experiment with 240 people, the first word came after 2, 9 or 20 seconds. How people worked hardly changed. Those who waited 2 seconds rated the answers *less* thoughtful and useful. Some of those with long waits grew frustrated or doubted the system ([2604.06183](https://arxiv.org/abs/2604.06183)). That was one session with a hosted model, not months of use. Still, it argues against heavy work on model load time. It is no reason to add a delay on purpose.

By its own formula ([`estimateLoadMs`](../../packages/core/src/schemas.ts)), the app expects about 9 seconds to load a 17 GB model. That is an estimate, not a measurement.

### 2.4 Useful before being asked, without interrupting

**Email is where time savings are best shown.** In the Copilot trial, people given access spent 12 minutes less per week reading email (7%). For regular users the estimate was about half an hour (18%). They answered as many conversations as before ([2504.11443](https://arxiv.org/abs/2504.11443)) [vendor]. The gain came from *less* time in email. A tracking study of 40 office workers points the same way: longer daily email time went with lower self-rated productivity and higher measured stress ([Mark 2016](https://doi.org/10.1145/2858036.2858262)).

**Timing decides whether help is welcome.** In a five-day study of 15 developers, 52% engaged with suggestions made at a natural break such as after a commit. In the middle of a task, 62% were dismissed ([2601.10253](https://arxiv.org/abs/2601.10253)). The authors warn about low statistical power, and active users fell from 18 to 8 over the five days.

**Batches beat a stream, and also beat silence.** In a randomised trial with 237 phone users, notifications delivered three times a day improved mood and sense of control. Getting none at all helped little and raised anxiety ([Fitz 2019](https://doi.org/10.1016/j.chb.2019.07.016), abstract). Results differ on stress: the study of 40 workers found no stress benefit from batching email.

**Many small approvals wear people down.** Over three weeks, people heeded app permission warnings less and less ([Vance 2018](https://doi.org/10.25300/MISQ/2018/14124), abstract). Fewer, fuller reviews are safer as well as more pleasant.

### 2.5 Does beauty last?

| Study | Finding |
|---|---|
| 60 phone users, 2 weeks ([Sonderegger 2012](https://doi.org/10.1080/00140139.2012.672658), abstract) | A good-looking product seemed easier to use at first. The effect faded |
| 110 people, 7 weeks, a coffee machine ([Sauer 2022](https://doi.org/10.1016/j.ijhcs.2022.102837), abstract) | Looks had no effect on the experience at all |
| Seven studies of bold product designs ([Buechel 2018](https://doi.org/10.1093/jcr/ucy002), abstract) | People tire of striking designs *less* than they expect to |

So looks do not make a tool feel more usable for long, but a striking design need not become annoying either. Enjoyment does go with continued use (2.1), so pleasure counts. It is more likely to come from the parts touched every day than from scenery. No study was found of a 3D scene in a work tool, or of sound in an assistant used for months.

### 2.6 What comparable products do

All from their own docs, so [vendor] throughout.

| Product | What it does | Relevance |
|---|---|---|
| LM Studio | Can run its server at login. Closing the app then hides it in the tray ([docs](https://lmstudio.ai/docs/developer/core/headless)) | The usual answer for a local server |
| Open WebUI Desktop | Has a global shortcut and "Start minimized to tray", off by default. **On 2026-11-01 it removed its floating chat bar** together with screenshot capture and clipboard auto-paste ([changelog](https://github.com/open-webui/desktop/blob/main/CHANGELOG.md)) | Added in April, fixed several times, dropped in November. A warning against building an overlay. The changelog gives no reason for this removal |
| ChatGPT | Its daily briefing (Pulse) was folded into scheduled tasks in June 2026. Tasks left unattended may pause. Since August, a new Gmail message can start one ([release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes)) | Hosted assistants now do scheduled inbox work as well |
| Raycast | Asks AI from its launcher, can attach the selected text or window, and supports Ollama on Windows ([manual](https://manual.raycast.com/ai/quick-ai), [changelog](https://www.raycast.com/changelog/windows/2)) | Quick local questions already have a good home elsewhere |

**Scheduled work is no longer an edge by itself.** What is left is scheduled work on private mail and files that stays on the PC, costs nothing per run, and changes nothing without a yes.

---

## 3. Recommendations

### 3.1 Keep scheduled work alive

**Today.**
- [`apps/desktop/src/main.ts:225`](../../apps/desktop/src/main.ts) quits the app when its window closes, and the server stops with it. The tray icon exists only while the window does.
- There is no start at sign-in.
- [`schedules.ts`](../../packages/server/src/schedules.ts) runs only while the server does, with a 12-hour catch-up. [ADR-0016](../adr/0016-scheduled-tasks.md) accepts that on purpose, to avoid a second process.
- `recoverInterrupted()` in [`task-store.ts`](../../packages/server/src/task-store.ts) marks every run that was waiting for approval as **failed** at the next start. Waiting plans survive; waiting changes don't.

**Change.**
1. On closing the window, hide it if any schedule is on or any run is active. Say so the first time: "Clockwork stays in the tray so your 08:00 task can run. Quit from the tray icon." Otherwise quit as now, or follow a setting. Quit in the tray menu always quits.
2. When the first schedule is saved, offer "Start Clockwork when I sign in", unticked. Electron supports it with `app.setLoginItemSettings` ([docs](https://www.electronjs.org/docs/latest/api/app)). Start without showing the window. Until there is an installer, it needs the same path and arguments as [`create-shortcut.cjs`](../../scripts/create-shortcut.cjs).
3. If the user quits while a run waits, name it and ask. Better, once 3.2 stores proposals in the database, keep them across restarts.
4. Show the next run and any skipped run in the tray tooltip.

This keeps ADR-0016's decision: still one process and no system scheduler. A sleeping PC still runs nothing until it wakes. `powerSaveBlocker` can prevent sleep, but a laptop on battery shouldn't be kept awake without an explicit choice.

**Did it work?** For each expected run, compare the scheduled time with the start of the task, and count runs that failed as "Interrupted". Target: on days the PC was on, nearly every run starts within a minute, and none is lost by closing the window.

**Risk.** A hidden app that holds graphics memory is unwelcome. Load no model until a run needs one.

### 3.2 Finish the run first, then ask once

**Today.** In [`delegation.ts`](../../packages/server/src/delegation.ts) every label change and every draft waits on `waitForDecision()`. The run stands still until the answer. With five replies to draft, the user approves one, waits while the model writes the next, and approves again. The approvals are right. Having to sit through the gaps between them is not.

**Change.**
1. For scheduled runs, let `gmail_label` and `gmail_draft` **set a proposal aside** instead of waiting. The proposal and its preview are stored, the tool answers "saved for the user's review", and the run continues. Leave file changes, shell, MCP and web calls as they are: later steps depend on their results.
2. End such a run in a new state, "ready for you".
3. Show it at the top of [`Home.tsx`](../../packages/web/src/components/Home.tsx), above the starters: "This morning: 14 emails read, 9 sorted, 3 replies drafted. Review." Counts come from code. The full list, including emails the model left alone, is one click away, because a missed email is the costly mistake.
4. Review on one page: labels grouped by change, drafts one by one with their text open for editing. A group can be accepted together. Every draft is still opened on its own.
5. Rebuild each preview at the moment of approval, and flag a thread that has a newer message.

**Rules that must not weaken.** Nothing reaches the mailbox without a yes ([ADR-0004](../adr/0004-human-approval-gate-for-mutating-tools.md)). The outside-content notice stays on each item ([ADR-0015](../adr/0015-approval-after-outside-content.md)). Accepting a group must not count as a sorting decision, since [ADR-0028](../adr/0028-sorting-email-from-the-users-own-decisions.md) learns only from changes and explicit confirmation. Sensitive folders keep waiting at every step. This needs an ADR of its own.

**Did it work?** `tool_calls` already stores when a proposal was made and decided. Measure the minutes from opening the review to the last decision, and the share of drafts kept, edited or refused. Target: a falling time with a steady or falling edit share (`edit_lessons`). If the time falls and refusals drop to zero, check whether the user has stopped reading.

### 3.3 Make the shortcut land in the message box

**Today.**
- `Ctrl+Shift+Space` works from anywhere, but only shows the window ([`main.ts:221`](../../apps/desktop/src/main.ts)). It does not start a chat or place the cursor.
- **Neither the interface nor the feature docs mention it.** The README says only "global hotkey", under architecture. If another program owns the combination, a line in the log file is the only sign.
- Files enter the chat through the file dialog only. There is no drop or paste handling for them in [`Thread.tsx`](../../packages/web/src/components/Thread.tsx).

**Change.**
1. The shortcut shows the window with the cursor in the message box. If the open chat is older than, say, an hour, start a new one. Pressed again, it hides the window. Never discard a half-written message or close an open review.
2. Show the shortcut on Home next to `Ctrl+K`, and in the tray menu. If it can't be registered, say so and let the user pick another.
3. Accept a dropped or pasted PDF or text file anywhere in the chat, through the existing attach code.
4. Offer "Paste what I copied" as a button. Don't read the clipboard by itself: it may hold a password.
5. Perhaps a "Send to Clockwork" entry in Explorer. Electron passes a second launch's arguments to the running app ([`second-instance`](https://www.electronjs.org/docs/latest/api/app)), and today they are ignored. Whether the entry works without an installer has not been tested.

**Don't build a floating overlay** (2.6). Loading the model when the shortcut is pressed is possible, since Ollama loads on an empty request ([FAQ](https://docs.ollama.com/faq)). Try it only if 1–4 leave the wait as the main complaint, and only when the GPU is idle.

**Did it work?** Count chats per week before and after from `conversations.created_at`, and ask the only question that matters: for the last ten quick questions, which window was opened? The app can't see that. The user can.

### 3.4 Search inside old chats

**Today.** [`history-search.ts`](../../packages/web/src/lib/history-search.ts) matches words in titles, and [`HistoryDrawer.tsx`](../../packages/web/src/components/HistoryDrawer.tsx) searches only the chats already loaded (100 by default). The message text sits in SQLite, unsearched, although the same database already uses full-text search for folders.

**Why.** People look things up again a lot. A study using a year-long log of 114 people's web searches put attempts to re-find something at up to 40% of all queries ([Teevan 2007](https://doi.org/10.1145/1277741.1277770), abstract). Over 230 employees who used one search over everything they had seen then used other search tools less ([Dumais 2003](https://doi.org/10.1145/860435.860451), abstract). In 85,000 look-ups by 345 email users, search and threads worked better than carefully built folders ([Whittaker 2011](https://doi.org/10.1145/1978942.1979457), abstract). ChatGPT's own notes from August describe search by *title* ([release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes)), so this may even be a small lead.

This is also the one kind of accumulated value that needs no guessing about the user. Automatic memory from chats was rejected earlier because stored memories leak into unrelated topics ([`local-intelligence-research.md`](local-intelligence-research.md), 2.7). Search shows the user their own words and nothing more.

**Change.** Add an FTS5 table over messages, kept in step with inserts and deletes. Return the chat, the date and the matching line, and open the chat at that message. Index attached documents by name only. Don't sort chats into folders automatically.

**Did it work?** Pick three answers from last month. Can the user find each one faster than by asking again?

### 3.5 One useful notice per finished run

**Today.** There are three notifications: a task needs an OK, a model is downloaded, a reply is ready ([`Desk.tsx`](../../packages/web/src/components/Desk.tsx)). **Nothing is sent when a task finishes or fails**, although [`design-research.md`](design-research.md) planned it. Clicking one shows the window but not the task. They are sent by the page, which asks for news every 30 seconds.

**Change.**
1. Send one notice when a scheduled or long run ends: "Inbox sorted. 3 drafts to review." Send failures too, in the same plain form. Don't show email senders or subjects on screen by default.
2. A click opens that run. Microsoft's guidance asks for exactly this ([Notifications design basics](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-ux-guidance)).
3. With 3.2 in place, a morning run gives one notice instead of one per approval.
4. Send them from the server process through the desktop shell, so they don't depend on a hidden page.
5. If five results in a row from a schedule were never opened, show "Pause this?" in the app. Don't send a notification about it.

The same guidance warns that too many interruptions make people switch the channel off.

**Did it work?** Time from "finished" to "opened", and the number of schedules switched off.

### 3.6 A plain record of what came of the work

**Today.** Each reply has a receipt. *Connections* shows how much the user changes drafts per month. Nothing adds it up.

**Change.** One page, opened on purpose, covering the last four weeks: runs that finished, failed or were skipped; drafts kept as written, edited, refused; minutes spent reviewing; reports saved. Everything comes from tables the app already has, stays in the local database, and needs no new tracking. Put the misses next to the hits. **Don't show "time saved".** The app can't know it, and a made-up number would undo the honesty of the receipts.

**Expect little from it as motivation.** Self-determination theory says people stay motivated when they feel in control and capable ([Peters 2018](https://doi.org/10.3389/fpsyg.2018.00797), abstract), but that paper proposes a model and doesn't test a page like this. Praise did nothing in the study in 2.2. The page is here because 1–5 can't be judged without it.

**How to judge with one user.** Write down four weeks of numbers before changing anything. For 3.2 and 3.5, alternate weeks with the old and new behaviour. One person's weeks vary a lot, so look for large differences, and drop what shows none.

---

## 4. What to avoid

| Idea | Why not |
|---|---|
| **Streaks, points, daily goals** | They work, which is the problem. In seven studies, people shown an unbroken streak continued more than people shown a broken one, whatever they had actually done, because keeping the streak becomes a goal in itself ([Silverman 2022](https://doi.org/10.1093/jcr/ucac029), abstract). A tool shouldn't create work to protect a number |
| **"We miss you" reminders** | They repeat the action without building the habit (2.2), and spend the one channel that approvals need |
| **Making it hard to quit, switch off or say no** | Pressure works in the short run. In two large experiments, mild dark patterns more than doubled sign-ups for a doubtful service, and aggressive ones caused a strong backlash ([Luguri 2021](https://doi.org/10.1093/jla/laaa006), abstract). For a privacy tool, trust is the product |
| **Hiding to the tray silently** | Same reason. Say it once, and let the user turn it off |
| **Suggestions while the user works** | Dismissed most of the time in mid-task (2.4) |
| **Fewer approvals by skipping them** | Hosted products do this. Here the approval is the reason to trust it with mail. Make it one good review instead (3.2) |
| **A floating chat bar or screen capture** | High upkeep, and the closest comparable product dropped it (2.6). Screen capture also widens what the app can see |
| **More furnishing for the 3D hall, sounds, a mascot** | No evidence that it lasts as a reason to return (2.5). Keep the hall and fix faults, but don't count on it |
| **Usage telemetry** | Not needed. The tables already hold what is worth knowing |
| **Doing the user's writing by default** | In four experiments (3,562 people), working with AI improved the task at hand, but motivation fell and boredom rose when people went back to working alone ([Wu 2025](https://doi.org/10.1038/s41598-025-98385-2), abstract). Suggested edits that the user accepts one by one are the better default |

---

## 5. For a newcomer

The same order holds, with one difference: a newcomer has no schedule yet and no history to search. Recommendation 3 helps them first. The first scheduled task is then the moment the app becomes more than another chat window, so offer it after a *successful* hand-started inbox run ("Do this every weekday at 08:00?"), once, and not at setup. Windows shows notifications only for apps with a Start menu shortcut and app ID ([Electron](https://www.electronjs.org/docs/latest/tutorial/notifications)). Someone running from a clone gets that only after `npm run shortcut`, so the README should say so.

---

## 6. Open questions

1. **How long does a real morning run take**, and how much of it is waiting for approvals? The stored times can answer this before anything is built. If waiting is a small part, 3.2 drops in priority.
2. **Does the model finish the inbox run reliably without someone answering along the way?** [`capability-gap-research.md`](capability-gap-research.md) found local models weak at long unattended work. 3.2 helps only if the steps stay short.
3. **How long does a cold start take**, from sign-in to a usable window? Not measured.
4. **Does the shortcut clash** with programs the user has? `Ctrl+Shift+Space` is a common choice.
5. **What sends the user to the browser instead?** Two weeks of short notes would be worth more than any study cited here. If the answer is mostly "a better model", none of these changes will help with those questions, and that is fine.
6. **Do people go back to old AI chats** as they do to email and web pages? No direct study was found.

---

## 7. Sources

**Read in the body for the figures cited**
- Copilot trial: [2504.11443](https://arxiv.org/abs/2504.11443) (Microsoft authors) · Response time: [2604.06183](https://arxiv.org/abs/2604.06183) · Proactive assistant: [2601.10253](https://arxiv.org/abs/2601.10253) · AI workflow over three weeks: [2402.09894](https://arxiv.org/abs/2402.09894) · Reminders and habits: [Stawarz 2015](https://doi.org/10.1145/2702123.2702230)

**Read as abstracts**
- Continued use: Mishra 2022, Franque 2020 · AI subscriptions: NBER 35953 · Privacy: Athey 2017
- Habits: Lally 2009, Buyalskaya 2023 · Streaks: Silverman 2022 · Motivation: Peters 2018, Wu 2025
- Trust: Dietvorst 2015, Dietvorst 2016 · Small costs: Gray 2006
- Email and notifications: Mark 2016, Fitz 2019 · Warnings: Vance 2018
- Finding things again: Teevan 2007, Dumais 2003, Whittaker 2011
- Looks over time: Sonderegger 2012, Sauer 2022, Buechel 2018 · Dark patterns: Luguri 2021

**Platform documentation**
- Electron: [app](https://www.electronjs.org/docs/latest/api/app) · [notifications](https://www.electronjs.org/docs/latest/tutorial/notifications) · [powerSaveBlocker](https://www.electronjs.org/docs/latest/api/power-save-blocker), all read from the `main` branch of the Electron repository
- Microsoft: [Notifications design basics](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-ux-guidance)
- Ollama: [FAQ](https://docs.ollama.com/faq)

**First-party product pages (read 2026-12-22)**
- [LM Studio](https://lmstudio.ai/docs/developer/core/headless) · [Open WebUI Desktop](https://github.com/open-webui/desktop/blob/main/CHANGELOG.md) · [ChatGPT release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes) · Raycast [manual](https://manual.raycast.com/ai/quick-ai) and [changelog](https://www.raycast.com/changelog/windows/2)
