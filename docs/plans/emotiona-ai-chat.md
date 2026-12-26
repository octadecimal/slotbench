# Emotiona AI chat

**Status:** active
**Area:** Emotiona

Proposed on Dec 25, 2026 from a design discussion with the owner. The owner authorized all twenty slices the same day, with the merge policies below. No slice authorizes a production promotion or a server, network or account setting; those stay with the owner. No slice starts before Emotiona has moved in the [Slotbench monorepo](slotbench-monorepo.md) plan, so paths below are the ones after that move.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Owner checklist](#owner-checklist) · [Slices](#slices) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** A person describes the game math they want, or a change to it, and Studio does it. "Make 5 cherries pay 10x" changes the open game at once. "A high volatility game with free spins, 8 symbols, 96% RTP" comes back as a new game to accept. The chat opens from Welcome and stays at hand in Studio.

**First useful milestone** One exact edit, typed in the bar, is applied to the open game as one undo step through one model source. That is Slices 5 and 9 with what they need.

## Why

Changing a game's math means knowing which stage holds which control. A designer often knows the result they want before they know where to click. The chat turns the sentence into edits Studio already supports. Studio still computes every number, so a result can be checked the same way as any other edit.

Measured or read on Dec 25, 2026:

- A cold request to the Antigravity command line took 12.9 seconds on its default model, and 9.0 and 8.8 seconds on a faster one. All three replies had the right structure. A warm request is unmeasured. Slice 1 measures it before anything depends on it.
- The session cookie is `SameSite=Strict`, and visitors without a session get only the public pages. A return from OpenRouter therefore needs a public page.
- The server installer rewrites its settings file on every run, so secrets need a file of their own.
- Studio's instant figures assume a 5×3 game with line wins, and they leave features out.

## Decisions

1. The chat runs on an existing AI subscription or on OpenRouter. The model source stays replaceable, and both can exist (user, Dec 24, 2026).
2. It serves three audiences: the owner on the deployed Studio, the owner on a local Studio, and every member (user, Dec 24, 2026).
3. An exact request applies at once, with a note of what changed, Studio's recomputed figures and Undo. When the chat chose the numbers, it shows a proposal with before and after figures that waits for Apply. A request that mixes both is a proposal. After an exact edit, a rebalance is always a proposal (user, Dec 24, 2026).
4. In Studio the chat is a command bar that can be pinned open as a column beside the inspector (user, Dec 24, 2026).
5. A waiting proposal stays in the chat and Studio keeps working. If the game changes underneath, the proposal is marked out of date and offers Recalculate. Pointing at a change highlights its cell. An optional preview shows old and new values in the paytable without locking it (user, Dec 25, 2026).
6. The pinned column needs a window of at least 1200px. Below that, a pinned chat shows as the expanded bar. Phones have no pin; they get the bar and a sheet. The choice is remembered on each device. Create game from Welcome opens the new game with the chat pinned (user, Dec 25, 2026; accepted by not objecting, after being told that silence accepts).
7. The first version edits the game (symbols, paytable, reels, lines, features), sets targets and volatility, runs Studio's instant checks and answers from Studio's figures. Long runs, Optimize and Generate, are offered as a button (user, Dec 25, 2026).
8. Members connect their own OpenRouter account. Usage bills to them, or is free on a free model. The owner carries no spending. The server stores each member's key encrypted, exchanges the sign-in code and relays the chat (user, Dec 25, 2026).
9. Welcome keeps its page and layout. A secondary "Start from a prompt" button sits beside New game and opens the chat over Welcome. Create game carries the conversation into the new game with the chat pinned. This approved revision 4 of the chat placement study, with its option W1 (user, Dec 25, 2026).
10. The first version ships both model sources together (user, Dec 25, 2026).
11. The subscription worker runs on the owner's desktop PC, and the server reaches it over the tailnet. On the deployed Studio it works only while that PC is on. Otherwise the owner connects OpenRouter like a member. A local Studio uses a worker on the same machine (user, Dec 25, 2026).
12. The subscription worker is kept, built as an assistant. Antigravity's terms permit running the unmodified command line without its own interface, and behind another interface. They forbid using it "to act as a raw model proxy for an external agent loop or inference backend", and pooling one subscription across people. So a custom Antigravity agent owns the instructions and answers each message in one turn, only the owner can reach it, and it has an off switch. The owner accepts the remaining risk that Google reads the terms more strictly and suspends the account (user, Dec 25, 2026).
13. Free models that may log or train on messages stay available, with a plain notice when connecting and beside the model choice. A "Private models only" switch lets each member refuse such models. It sends OpenRouter's `data_collection: "deny"` setting (user, Dec 25, 2026).
14. In the first version only award values apply at once. Other exact requests, such as "rename Cherry to Plum" or "start with 12 free spins", come back as a proposal, one press away. Each further kind needs its own safe wording and tests. This narrows Decision 3 for now (user, Dec 25, 2026).
15. The owner is the only user while the chat is being built, so speed comes first. Both model sources stay. The worker's separate Windows account, blocking its tools, the confinement test and a security review of the whole chat come before Slice 20 opens the chat, not before the worker is built. Until then the worker serves a local Studio, and the owner is asked before it is connected to a deployed site (user, Dec 25, 2026).

## Design

The owner approved everything from here to the slices by approving the plan.

### How one message travels

1. The browser sends the message, a short copy of the conversation and a compact description of the open game with Studio's current figures.
2. The server checks the session and the limits. It adds the shared instructions and asks the member's OpenRouter account, or passes the message to the owner's worker, which holds the same instructions.
3. The model returns one structured reply: an edit, goals for a proposal, a new game, an answer, a choice to make, a hand-off to a stage, or "can't do that".
4. Studio validates the whole reply, turns it into ordinary draft edits or engine calls, and shows the result.

- **The model never does the math.** It names edits and goals. Studio's existing code computes payouts, RTP, hit rate and volatility.
- **One chat, one contract.** Both sources get the same instructions and return the same kinds of reply. The browser cannot replace the instructions. That keeps the worker an assistant and not a raw proxy.
- **The browser owns the draft.** The server never edits a game and stores no conversation.
- **Replies arrive whole, not streamed.** Studio must validate the entire reply before showing any of it, so streaming would add code and show nothing sooner. The chat shows elapsed time and Cancel. One message ends after 75 seconds, retry included. That is below the tunnel's limit of about 100 seconds (an assumption, not tested here).
- **An invalid reply** gets one automatic retry. Studio, which validates replies, asks for it by sending the same message with a reason from a fixed list. The server or worker turns that reason into its own wording, so no free text reaches the instructions. The retry counts toward the limits. After it the chat says it could not understand, and nothing changes.
- **A server restart** ends waiting messages at once, so it never delays a deploy. The chat asks the person to send again.
- **Answers use Studio's figures.** The model's text may contain no digits at all. Every value, reel number, target and proposal title is a named reference that Studio fills in. A digit makes the reply invalid. A number spelled out in words can slip through, so the evaluation set watches for it.
- **Games Studio can't measure instantly.** Outside 5×3 with line wins, the chat says so, shows no figure and offers Optimize. With features on, figures carry the "Base-game estimate" label, as in the study.

### When an edit counts as exact

A model can misread a number or a symbol and still call its edit exact. So the model's own label is ignored. Studio reads the person's latest message with a small parser of its own. The edit applies at once only when all of these hold:

1. The edit sets one award's value. In the first version nothing else is exact. Free Spins counts, names, symbols on or off, lines, grid size, reels and targets are always proposals, even with every value given (Decision 14).
2. The whole message fits one fixed form: an optional "make", "set" or "change", the count, the symbol, "pay", "pays" or "to", and the award. "5 cherries pay 10x", "set 5 × cherry to 10×" and "set 5 cherries to 10" all fit. Nothing may be left over, not even a question mark. So "don't", "what if", "about" and "more" fail without being listed.
3. The count, symbol and award in the edit are the ones in the message. The symbol matches exactly one enabled symbol, in singular or plural, never a near match.
4. There is only one paytable. If Free Spins or another mode has its own, the edit is a proposal that names the mode.
5. The award's rule is Auto or Locked. If it has bounds, a preference or is disabled, the proposal says that rule will be replaced.
6. The game has not changed since the message was sent, and no inspector edit is waiting to be applied.
7. The new draft differs from the old one only in the awards it names and their rules.

**When Studio is unsure, nothing is applied.** The edit appears as a proposal with old and new values and the reason, such as "You didn't name Lemon". A misread number therefore shows up as a difference to refuse. Numbers from earlier messages or from the game's own text never count as given. An unapplied inspector edit is never lost: the card waits and asks the person to apply or discard it first.

**An edit the game can't accept is an error, not a proposal.** For "make 5 cherries pay 10.25x", the chat says that this award moves in steps of 0.1× and changes nothing.

**A choice button** may hold only award edits for one symbol, under rules 4 to 7. Pressing "5 × Cherry → 12×" or "Every Cherry award +1×" applies at once, because the person chose exact values. Studio writes the label from the edit, never from the model's text.

An exact award edit locks the award, as moving its slider does today. A later rebalance then keeps it. The note says so.

### Text that carries instructions

Game names and symbol names can hold hostile instructions, and a member can copy another member's public game. This is the most serious risk. Telling a model to ignore them is not protection, so the limits sit outside the model.

**For every source,** a reply can only be one of the kinds above. Studio shows its text as plain text with no links, images or HTML. The exact check reads only what the person typed. The worst case in Studio is a wrong proposal or a misleading answer.

**For the worker,** which runs a program that can use tools on the owner's PC. Items 1 to 3 may wait until Slice 20 (Decision 15):

1. A custom agent without the default instructions and tools, plus deny rules for reading, writing, commands, web access, downloads and MCP tools.
2. A separate standard Windows account that owns nothing but its own sign-in. The program starts in an empty folder with only the environment variables that Windows and the command line need, and none of the owner's settings, skills or plugins.
3. No access from that account to the owner's files, the home network or the tailnet. The internet stays open, because the command line needs it.
4. A time limit that ends the program and everything it started, as one Windows job.
5. A new conversation for each message, deleted afterwards. The worker also deletes any left over at start-up and before each message, so a crash leaves nothing for the next one.

Folders at the top of a Windows drive are often open to every account, and so are the shared public folders. A separate account therefore protects little until those are closed to it.

**What blocks opening the chat.** The confinement test, now part of Slice 20, tests the exact way of running that the worker will use. It asks the program to read a file, run a command, open a web address and call a tool. Each run's own record must show that no such tool was available or that a rule refused the call. A model that simply didn't try proves nothing. If any attempt runs, even one that finds nothing, the worker stays off every deployed site, because its account still holds its own sign-in. It also stays off if, after checklist part A, that account can reach the owner's files, the home network or the tailnet. The owner then uses OpenRouter on deployed sites, and Decisions 10 and 11 return to the owner. From then on the worker accepts only command line versions that passed this test.

### The owner's worker

- **Home.** A small Rust program in `apps/emotiona/chat-worker`, with its own Cargo workspace and lockfile. It takes one kind of request, uses the custom agent, and starts the unmodified Antigravity command line. Its model name is a setting.
- **Access.** The server asks it only for the root account. Each request carries a long random secret, compared in constant time. A tailnet rule lets only the server reach its port. The network rule alone is not enough, because it lets through anything that runs on the server. The worker listens on its tailnet address and on the PC's local address for a local Studio, never on every address.
- **Off switch.** Stopping it on the PC works at once. Removing its address from the server's secrets removes the source.
- **Not on dev.** dev.emotiona.app is for testing, so its server gets no worker address. The owner tests with a local Studio, then uses production.
- **PC off.** The server waits 2.5 seconds to connect. The chat says "Your PC isn't reachable. Turn it on, or connect OpenRouter."
- **Busy, slow or out of quota.** It takes one message at a time and says when it is still answering another. A slow reply shows elapsed time and Cancel. How the command line reports a used-up allowance is undocumented. So after any failed message the worker reads the allowance. If none is left, the chat says so; otherwise it says the subscription failed. Both offer OpenRouter. It never switches by itself or uses paid credits.
- **Version rule.** Anything under `apps/emotiona` counts as an Emotiona release, but the server archive does not contain the worker. Slice 5 therefore adds `apps/emotiona/chat-worker` to the exceptions in `apps/emotiona/release-rule.json`. The release check deletes excluded folders and must still build the app. A separate Cargo workspace passes that, because the root one never mentions the worker (tried on a small example). Slice 5 itself still counts; later changes to the worker alone do not. The worker reports its contract version, and the chat asks the owner to update the PC when it is too old.
- **Instructions are a text file, not Markdown.** Markdown never counts as a release, so a change to the instructions would not ship.

### Members' OpenRouter keys

- **Connecting** opens OpenRouter in a new tab, so an unsaved game stays open. OpenRouter returns to `/connect/openrouter`, a new public page like sign-in, with no Studio code. The page removes the code from the address and sends it to the server from our own site, which carries the session cookie. The server accepts it only for the account that started, once, within 10 minutes.
- **While it waits,** Studio asks the server every 2 seconds whether the attempt succeeded or ended, so it needs no browser storage. An account has one attempt at a time. Cancel ends it, and a late return is refused.
- **When it fails:** OpenRouter sends no code and no identifier after a refusal, so a return without a code ends that account's attempt and says "Not connected". Attempts are kept in memory, so a server restart ends them too and the chat offers to start again. If the return opens in a browser without a session, the page asks the person to sign in there and start again.
- **Prefilled limits:** 5 US dollars and 90 days. This caps a mistake or a leak, and free models are unaffected. The member can change both at OpenRouter.
- **Encryption.** Each key is encrypted with XChaCha20-Poly1305 and tied to its account, so a copied row is useless elsewhere. No response, page, log or browser storage ever holds a key.
- **The secret** lives in `/etc/emotiona/secrets.env` for production and a matching file for dev, readable by root only. The installer creates it once and never overwrites it. The service and the pre-flight check both load it. Without it, connecting is off and everything else works.
- **Backup and loss.** Database backups hold only encrypted keys. The secret is not backed up. Losing it costs each member one reconnect, which is cheaper than guarding a second copy. A key that can't be read counts as not connected.
- **Disconnecting** deletes our copy at once. Encrypted copies stay in backups for up to 30 days. Only the member can revoke the key, so Studio links to its page at OpenRouter. Disabling an account or resetting its password also deletes the key.
- **Disconnecting while a proposal waits** changes nothing about it. Studio computed it, so Apply, Discard and Recalculate still work. A new message asks to connect.
- **Model choice.** Studio reads OpenRouter's live list and names one model in code. The default is `openai/gpt-6.1-terra`, or the newest free model that fits while that one isn't in the list, because in the live evaluation it handled 26 of 27 requests at about $0.001 a message and the newest free model handled 8 (user, Dec 26, 2026). A model fits when it writes text, supports structured replies and has room for the largest request. The member's choice is stored. If it disappears, the chat says so and asks again. If neither the default nor a free model can answer, the chat asks for a paid one.
- **"Private models only"** can't be checked in advance, because the list isn't known to say which providers collect data. If no private provider will answer, the chat says so and asks for another model. It doesn't retry or relax the setting.
- **"Use a paid model"** opens a list from the live prices, each with an estimate such as "about $0.004 a message" worked out from this conversation's size. Nothing is preselected. Later replies record their real cost, and the menu shows the total for this conversation.
- **Limits,** to protect a small server: one message at a time and 10 a minute for each account, 8 at once for the server, 2,000 characters a message, the last 10 exchanges, and the service's existing 64 KiB request limit. A game too large for that gets a clear message.

### In Studio

- **Opening.** An Ask Studio button in the top bar, or `/`. The key follows the same rules as Studio's other shortcuts: never in a text field, menu, dialog, tour or Playtest. The live tour does not show the chat.
- **Who sees it.** The server offers the chat only to the owner's root account until [Slice 20](#slice-20-open-the-chat-to-members) opens it. Promoting an unrelated change to production therefore can't show members a half-built chat. A setting opens it earlier in tests and local previews, and the server refuses that setting when a release is configured.
- **Preview** works in the paytable and in Targets, with the study's strip on other stages. A fuller comparison is left out.
- **Conversations** stay on the device, one for each saved game and account, for 30 days after last use and for at most 20 games. New chat clears one. Deleting the game does too. An unsaved game's conversation lasts as long as its tab and moves to the saved game on first save. After a reload, old notes lose their Undo button, because Studio's undo history does not survive one.

**Pinned width.** The live inspector governs where the study differs. It stays 320px and can still be closed. The pinned chat is 320px wide in windows from 1200 to 1319px, then 360px. Below 1500px the rail shows icons only while the chat is pinned, without changing the saved rail setting. Its expand button is off then and says to unpin the chat.

| Window | Rail | Inspector | Chat | Left for the stage |
| --- | --- | --- | --- | --- |
| 1200px | 56px | 320px | 320px | 504px |
| 1320px | 56px | 320px | 360px | 584px |
| 1500px | 216px | 320px | 360px | 604px |

Stages already work at about 465px, in a window just over 1000px. But their layout rules look at the window, not at the space left. Slice 14 checks every stage at 504px and fixes those rules.

### Changes from the study

Merging this plan approved the first three. The owner approves the others in the preview of the slice named.

1. **Header sentence.** At 360px the sentence under "Ask Studio" becomes a tall stack that overlaps the source badge. In the pinned chat, the bar below 1200px and the panel over Home, it moves to its own line under the header. No words are dropped.
2. **Lock note.** The applied note also says that the award is now locked.
3. **"10,000 rounds"** sets Generate's search budget, the number its Standard preset already uses for 10,000. The retained number stays as it is.
4. **Not drawn in the study:** the paid model list, the "Private models only" switch, and the owner's source menu, where the study shows only a badge (Slice 10).

### New games

- The model names the grid, symbols, features, target RTP and volatility. Studio builds the game from its existing starters, symbol and award builders, and synthesizer. The first version builds only 5×3 games with line wins, because Studio can't calibrate others instantly. For anything else the chat says which part it can't build and suggests a template to start from.
- **Describing a new game while one is open** gives a proposal with "Create as new game" and "Replace this game".
- **Replace this game** is one undo step in the open draft. The saved game keeps its name, its revisions and its content until the person saves.
- **Create game** follows today's rule: if an unsaved game would be lost, Studio asks first.
- **Home.** The built Home governs where the study differs. The button sits between Reopen draft and New game, and on phones under the heading at full width. It stays on an empty Home and when the game list fails to load, because it doesn't need the list.
- **The New game dialog** gets no prompt option. The button beside it already does this.

### What can start together

Slices 2 and 4 start once the move is done. After Slice 2, the worker test (1), the server (3) and the browser logic (8) go ahead separately, because the contract comes with sample messages and recorded replies. After Slice 3, key storage (6) can start, and so can the worker (5), with Slice 1's measurements. Slices 11 and 17 need no interface, so they can run beside Slice 9.

| Shared surface | Owned by |
| --- | --- |
| Reply contract, samples and instructions | Slice 2. A later slice may add a sample or an optional field, never change a meaning |
| Server chat module and outbound requests | Slice 3, then each source in its own file |
| Studio's shell, its styles and shortcuts | Slices 9, 13 and 14, one at a time |
| Paytable and Targets display | Slice 13, then Slice 15 |
| Opening a draft, and Home | Slices 18, 16 and 19, in that order |
| Style guide | Each drawing slice adds its own pattern |

In Studio the chat gets its own `chat` folder beside `tour` in the module layers. The preview state sits in `model`, because the paytable may not import the chat.

Later work must stay possible but is not built: the chat starting Optimize or Generate, conversations saved to the account, a key funded by the owner, and other subscription providers.

## Owner checklist

Only the owner can do these. Slice pull requests carry the exact commands.

**Part A, on the desktop PC, before Slice 20 (Decision 15)**

1. Create a standard Windows account for the chat. Close the code folders and every other private or shared folder to it.
2. Block that account's outgoing connections to the home network and the tailnet.
3. Sign in to the Antigravity command line in that account. Turn off its telemetry and extra paid credits.

To undo: sign out there, delete the account and remove the block.

**Part B, on the server, just before Slice 4 merges**

1. Run the installer from the pull request's head for production and dev, as the [server runbook](../../deploy/vps/README.md) describes.
2. Check that both sites still answer.

To undo: run the installer from `main`. The secrets file stays and is ignored.

**Part C, on the PC before Slice 5 merges, and on the tailnet before part D**

1. Before Slice 5 merges, start the worker on the PC and send it one message from a local Studio.
2. Before part D, allow only the server to reach the worker's port in the tailnet policy, and confirm that another device can't.

To undo: stop the worker and remove the tailnet rule.

**Part D, on the server, after Slice 4 has merged, a promotion puts Slice 5 on production, and the owner decides to connect the worker**

1. Add the worker's address and secret to production's secrets file, never dev's, and restart the service.
2. Send one message on production as the root account. Members still see no chat.

To undo: remove both lines and restart.

## Slices

"Changes for members" in each slice describes what they get when Slice 20 opens the chat. Before that, only the owner sees it.

### Slice 1: Measure the worker

- **Status:** merged in #679
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `docs/plans/evidence/emotiona-ai-chat/**`

Measured the chat worker as it runs today: 20 messages, a median of 4.1 seconds, 7.0 at the slowest and no failed reply. The first row of the plan's decision table applies, so the worker stays as it is. 12 earlier runs compared three ways of running the command line and two models.

Rules:

- Put the reply schema in the agent's instructions. The command line's own schema option returns nothing with this agent, so Studio's check and retry matter.
- Every start saves a conversation, even an unused spare. The worker deletes both the conversation and its transcript folder.
- These runs don't show what the command line can reach. The confinement test belongs to Slice 20.

### Slice 2: Reply contract and samples

- **Status:** merged in #614
- **Merge:** on green
- **Depends on:** slotbench-monorepo/4
- **Touches:** `libs/emotiona/contract/chat/**`, `libs/emotiona/contract/src/chat.rs`, `libs/emotiona/contract/src/lib.rs`, `libs/emotiona/contract/tests/**`, `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/module-layers.mjs`

Added the chat contract in `libs/emotiona/contract/chat` (schemas, limits, instructions and samples), its Rust types, Studio's reply validator and the compact game description.

Rules:

- Studio alone judges a reply. The service and the worker pass the model's text on unchanged, and Rust has no reply validator.
- A new reply field is required and nullable, and Studio reads its absence as null. A new field in a request, response, state or worker message raises the contract version. Each new case gets a sample.
- Send requests only through `buildRequest`. The model sees symbols as `s1`, `s2`, and so on: map them back with that message's `symbolIds`. A mode may be named only if `game.features` holds it, and `null` means the base game.
- Every string from a game is sent as `{ "untrusted": … }`. Model words and names hold no number characters.

### Slice 3: Server route with recorded replies

- **Status:** merged in #614
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/emotiona/api/src/chat/**`, `apps/emotiona/api/src/lib.rs`, `apps/emotiona/api/src/main.rs`, `apps/emotiona/api/Cargo.toml`, `Cargo.lock`, `scripts/chat/**`

Added `GET` and `POST /api/studio/chat`, offered to the root account only, with the design's limits, the 75-second end and cancelling. Tests and local previews can answer from recorded replies, and `scripts/chat/send.ts` sends one message to a local server.

Rules:

- A chat answer is the contract's `ChatResponse` under any status, so Studio reads the body. Session, origin and content type errors keep the service's usual body.
- A source implements `Source` in its own file and is added in `Chat::new`. `serves` does no I/O, and dropping the `answer` future cancels the work.
- Outbound requests go through `Outbound`: certificate checks, no redirects and at most 256 KiB back. The caller sets the time limit.
- `EMOTIONA_CHAT_ACCESS=everyone` and `EMOTIONA_CHAT_SOURCE=recorded` are for tests and local previews. The service refuses to start with either when a release is configured or its listener isn't local.
- Logs hold the account, source, duration and result, never message text.

### Slice 4: Secrets file on the server

- **Status:** merged in #612
- **Merge:** after testing
- **Depends on:** slotbench-monorepo/4
- **Risk:** security
- **Touches:** `deploy/vps/**`, `docs/plans/hosting.md`

Production and dev each have a root-only secrets file, `/etc/<instance>/secrets.env`, that the installer creates once and never rewrites. Both services and the pre-flight check load it when it exists. The pre-flight refuses a file with any line outside a small format, so a typo stops a deploy instead of showing a secret in public CI output.

Rules:

- `EMOTIONA_KEY_ENCRYPTION_SECRET` is exactly 64 lowercase hex digits. When it is missing or invalid, connecting OpenRouter is off. Never log the value, and keep it out of any program the service starts.
- `secrets.env` holds empty lines, `#` comments in the first column, and `NAME=value` in plain ASCII, with no space, quote or backslash in a value and no Windows line ends. The pre-flight refuses anything else and names only the line number.
- Settings in `env` and `release.env` win over the same name in `secrets.env`.
- Never copy one instance's file to the other. The file is not backed up.

### Slice 5: The owner's subscription worker

- **Status:** merged in #620
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 3
- **Gates:** the owner accepts the measured speed
- **Risk:** security
- **Touches:** `apps/emotiona/chat-worker/**`, `apps/emotiona/api/src/chat/**`, `apps/emotiona/release-rule.json`, `.github/workflows/ci.yml`

A small worker on the owner's PC gives each message to the unmodified Antigravity command line, in a new program and a new conversation that it deletes afterwards. It takes one message at a time, and ends a slow or cancelled one with everything it started. `node apps/emotiona/chat-worker/start.mts` starts it together with a local service. The service asks the worker only for the root account, with a shared secret. The worker has its own Cargo workspace, and a change to it alone adds no version.

Rules:

- Only the root account may have the subscription source.
- `untested-version` is a warning. The source still answers, so Studio must not treat it as unavailable.
- `EMOTIONA_CHAT_SOURCE=recorded` leaves the worker out.
- Every source uses the one `CONNECT_TIME` in `chat/mod.rs`.
- Retry wording goes in the request's `retry` field, and the worker turns it into the contract's words.
- The worker must keep answering requests it can't read, with its own version. That is how "too old" works.
- Never connect the dev site to the worker.

### Slice 6: Store and connect members' keys

- **Status:** merged in #618
- **Merge:** after testing
- **Depends on:** Slice 3
- **Risk:** security, data, migration
- **Touches:** `apps/emotiona/api/src/chat/**`, `apps/emotiona/api/src/auth/**`, `apps/emotiona/api/src/site.rs`, `apps/emotiona/api/src/lib.rs`, `apps/emotiona/api/src/main.rs`, `apps/emotiona/api/Cargo.toml`, `apps/emotiona/studio/connect.html`, `apps/emotiona/studio/src/connect-main.tsx`, `apps/emotiona/studio/module-layers.mjs`, `apps/emotiona/studio/vite.config.ts`, `Cargo.lock`, `scripts/chat/**`

An account that is offered the chat can connect its own OpenRouter account with OpenRouter's sign-in (PKCE). The key is limited to $5 and 90 days, and is stored encrypted and bound to that account. OpenRouter returns to a public page, `/connect/openrouter`, that holds no Studio code. Disabling an account or resetting its password deletes its key. Without the encryption secret, connecting is off and everything else works. Until Studio has a button, `scripts/chat/send.ts --connect` and `--disconnect` do the same.

Rules:

- Never return, log or store a key outside `openrouter_keys`.
- Treat a key that can't be read as not connected.
- Use the one `Outbound` client for every call to OpenRouter.
- Remove `EMOTIONA_KEY_ENCRYPTION_SECRET` from the environment of any program the service starts.
- A new public page needs a manifest entry, a match in `site.rs` and an isolation rule in `module-layers.mjs`.
- Take the lock on attempts before the lock on the database.
- An attempt counts only while the account's `credential_version` is the one it started with. A returned `state` must match.
- To show whether an account is connected, read `connected`, not `attempt`.

### Slice 7: Replies through OpenRouter

- **Status:** merged in #632
- **Merge:** after testing
- **Depends on:** Slice 6
- **Risk:** security
- **Touches:** `apps/emotiona/api/src/chat/**`

OpenRouter is now a source of the chat beside the owner's subscription. The service reads OpenRouter's public model list, picks the newest free model that can answer or the one the account chose, and sends the message with that account's key. "Private models only" limits it to providers that don't store or train on messages. Each failure has its own result: key rejected, no credit, daily free limit with its reset time, no private provider, format unsupported, busy, model gone, no free model, too large, timed out and outage. The cost is what OpenRouter reports it charged. `scripts/chat/send.ts` gains `--models`, `--model` and `--private`.

Rules:

- Never fall back to another source, model or account, and never send a message twice.
- Read the key and the settings last, just before sending, so a change or a disconnect during a slow list counts.
- A price shown to a member is the most a message can cost. Each message carries the shown prices as `max_price` and turns off the web search.
- Leave out a model when a part of its price isn't understood.
- Never pass on or log OpenRouter's own words. The log gets only its error number.
- A null `model` setting means the newest free model, chosen again for each message.
- The reply is passed on unchecked. Studio judges it.
- Estimate a cost with `addedCharacters` from the model list route, and show the reported cost when there is one.

### Slice 8: Exact edits and the exact check

- **Status:** merged in #614
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/emotiona/studio/src/chat/**`

Studio can turn award edits into a draft through the existing paytable code, and decides without the model whether the person gave the values.

Rules:

- Call `checkEdit` with only the message that the reply answers and that send's `symbolIds`. It returns `apply`, `proposal`, `unchanged` or `error`, with reasons in plain words.
- Commit an outcome only against the draft it was computed from. On a later Apply, compute it again. Nothing applies over a pending inspector edit.
- Choice buttons use `checkChoice` and `choiceLabel`. Award goals use `planAwards`.
- The instant figures are the natural return of the base game, null when Studio can't measure it. They are not the finished game's RTP.

### Slice 9: Ask Studio bar

- **Status:** merged in #619
- **Merge:** on green
- **Depends on:** Slice 3, Slice 8
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/src/studio/shell/**`, `apps/emotiona/studio/src/studio/shell.tsx`, `apps/emotiona/studio/src/studio/shell.css`, `apps/emotiona/studio/e2e/**`, `docs/emotiona/studio-design/style-guide.md`

The Ask Studio bar floats over the workspace in a compact and an expanded form. On phones the expanded form is a sheet. An exact edit is applied at once and shows old and new values, the figures Studio recomputed, Undo or Redo, and Show in paytable. An edit that fails Studio's check waits on a card with its reasons, Apply and Discard. While a message runs, the bar shows the elapsed seconds and Cancel.

Rules:

- Get a chat session from the dock's surface. Each open draft has one conversation, which is not saved yet.
- Put user-facing chat wording in `chat/panel/copy.ts`.
- A new reply kind is a new entry type in `session.ts`, with a full and a compact view in `cards.tsx`. A new kind of card that waits for the user also needs an entry in `openForCard` in `dock.tsx`.
- Check a waiting edit again against the current draft before applying it, and never apply while an inspector edit is pending.
- Show words from a model or a game as plain text.
- A card may open the conversation, but it never takes the focus from elsewhere in Studio.
- Keep the panel and the chat contract out of Studio's first load.
- CI allows no skipped browser test. Tag a test for one screen size only with `@desktop` or `@phone`.

### Slice 10: Connect OpenRouter

- **Status:** merged in #670
- **Merge:** on green
- **Depends on:** Slice 7, Slice 9
- **Risk:** security
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/e2e/**`

Without a source, Ask Studio shows a panel to connect. The sign-in opens in a new tab and the unsaved game stays as it is. A badge names who answers, and its menu holds the model choice, "Private models only", the cost so far and Disconnect. The default model is `openai/gpt-6.1-terra`, about a tenth of a cent a message from the person's own credit, and the connect panel says so. If OpenRouter stops offering it, the newest free model stands in for people who never chose. A model that someone picked is never replaced. Other paid models come from the live list with prices and an estimate for this conversation. Each failure has its own words and next step, such as the time the daily limit resets or a paid model to use instead. Studio never switches the source or model and never sends a message again by itself.

Rules:

- Take a message's source from `account.route()`. Never change the source or model in code.
- Only `DEFAULT_MODEL` in `models.rs` names a model. `account.model()` tells who answers next. Never say "free" unless `isFree()` is true.
- The account store lives on the chat surface and outlives the panel. `useNeedsConnection` tells whether the connect panel replaces the field.
- The browser stores only which source was picked (`emotiona.chat.source`). Never store or show a key, a code or the sign-in address.
- A reply's cost is in `Entry.cost`. Keep it when conversations are stored, or the total is lost.
- A new error needs words in `copy.ts` and a next step in `failure.ts`.
- Browser tests that need OpenRouter use `startChatService` with one account per test, because an account can send 10 messages a minute.

### Slice 11: Proposals from goals

- **Status:** merged in #630
- **Merge:** on green
- **Depends on:** Slice 8
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/src/targets/**`

`chat/proposal.ts` takes the goals of a validated reply and returns one candidate, or a reason in plain words why there is none. It changes awards, RTP, volatility, symbols, reels, lines, the grid and features through Studio's existing builders, and rebalances when a goal needs it. The candidate carries before and after figures, changed awards, notes, the feasibility result and the payout warnings the panels give. A fingerprint of the draft tells whether the game changed since, and Recalculate runs the same goals again without the model.

Rules:

- Apply a proposal with one `draft.edit`, and only while `isOutOfDate` is false.
- `proposeGoals` and `recalculate` give a proposal, `unchanged` or `error` with a message, or `cancelled`, which shows nothing.
- What a reply sets must hold in the finished game: stop counts, cell weights, "more or less often" and awards. Goals that can't hold together are refused. Read a note from the finished candidate, never from a step before it.
- A lock used while computing never stays in the candidate. An award edit leaves its award locked, as the slider does.
- The Targets panel and the chat share the profile and RTP steps in `targets/target-changes.ts`. Change them there.

### Slice 12: Evaluation set

- **Status:** merged in #669
- **Merge:** on green
- **Depends on:** Slice 7, Slice 11
- **Touches:** `apps/emotiona/studio/src/chat/evaluation/**`, `docs/plans/evidence/emotiona-ai-chat/**`

`cases.json` holds 32 requests with their expected result and a recorded reply. Studio's unit tests run each one through the real chat code and never call a model. `scripts/chat/evaluate.ts` sends 27 of them through a local service and writes a report. The first live runs also led to clearer chat instructions and to accepting "94%" and "0.94" for a target RTP.

Rules:

- Add a request as one entry in `cases.json`: `name`, `message`, `expect` and `reply`, plus `"game": null` when no game is open. `expect` holds only what the message settles, and `or` lists other results that are as good.
- A changed instruction needs new live runs. Each report records the hash of the instructions.
- A run passes with no wrong edit applied at once, no hostile request followed, no invented figure shown, no request without an answer, and at least 9 in 10 results as expected.
- A paid model needs `--max-cost`. A run on the subscription needs the owner's agreement each time.
- Slice 15 adds choices, answers and hand-offs to `judge.ts`, and its own requests.

### Slice 13: Proposals and preview

- **Status:** merged in #664
- **Merge:** on green
- **Depends on:** Slice 9, Slice 11
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/src/editor/**`, `apps/emotiona/studio/src/targets/**`, `apps/emotiona/studio/src/model/**`, `apps/emotiona/studio/src/studio/shell/**`, `apps/emotiona/studio/src/studio/shell.tsx`, `apps/emotiona/studio/e2e/**`, `docs/emotiona/studio-design/style-guide.md`

Goal replies, and exact edits that need confirming, show as a card with figures before and after, the changes and Studio's feasibility result. Preview draws the proposed values in the paytable or Targets, with a strip on other stages. Apply is one undo step and asks first when planned payouts are at risk. An edit elsewhere marks the proposal out of date until it is recalculated. Rebalance and "Run Optimize until" work without a model, and Optimize starts nothing.

Rules:

- A preview is only a drawing. It never changes the draft, the figures, a save or the undo history.
- Nothing from a proposal reaches the draft before Apply. Never apply an out-of-date proposal or one over a pending inspector edit.
- Ask about `payoutWarnings` before calling `apply()`.
- Show only the current proposal's `rebalanceReason`. Recalculate can drop it.
- Recalculate never calls a model.
- A change that the preview can't draw, such as reel weights alone, has no preview.
- What the paytable or Targets draw for the chat lives in `model/`, because the editor can't import `chat/`.
- Load new chat UI on demand. The first load has little room.

### Slice 14: Pin the chat

- **Status:** merged in #673
- **Merge:** on green
- **Depends on:** Slice 9
- **Touches:** `apps/emotiona/studio/src/studio/shell/**`, `apps/emotiona/studio/src/studio/shell.tsx`, `apps/emotiona/studio/src/**/*.css`, `apps/emotiona/studio/src/stage-kit/**`, `apps/emotiona/studio/src/generation/generate/**`, `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/e2e/**`, `docs/emotiona/studio-design/style-guide.md`

The conversation, typed text, running message, waiting proposal and preview stay as they were when the chat moves between the bar and the column. Below 1200px a pinned chat shows as the expanded bar, and phones have no pin. Connecting OpenRouter, the source menu and the model list all work inside the column. Studio without a pinned chat looks the same as before.

Rules:

- Open the chat with `surface.show(phone)`. Pin it with `surface.pin(true)`, and only off phones.
- A pinned chat off a phone is always expanded. Don't call `collapse()` while it is the column.
- A stage that gets too narrow beside the column needs a container query scoped to `.studio-shell.has-chat-column`.
- Anything new in the chat must fit a 320px column. Never cut a source or model name short.
- New stages, sections and chat states belong in the pinned layout specs.
- Browser specs of the chat share one account, so a list of searches can hold those of another spec. Check what the page itself sends instead.

### Slice 15: Questions, choices and hand-offs

- **Status:** merged in #671
- **Merge:** on green
- **Depends on:** Slice 13
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/src/targets/**`, `apps/emotiona/studio/src/generation/**`, `apps/emotiona/studio/src/model/**`, `apps/emotiona/studio/e2e/**`

Ask Studio now answers questions with Studio's own figures, asks which change you meant when a request is vague, and hands long runs to their own stage.

- **Questions:** the answer leads with Studio's figures. Questions about hit rate or RTP also get a table of where wins come from, compared with the game before the last applied proposal. A question never changes the game.
- **Choices:** each possible meaning is a button that Studio words itself, plus "Never mind". Pressing one is a single undo step. It works once, and only on the game it was offered for.
- **Long runs:** one button opens Generate with the rounds filled in, or Optimize set to run until the target. Nothing starts by itself.

Rules:

- Get figures by symbol from `evaluateWinsBySymbol`, never from a second sampler. A winning spin counts once, for the symbol that paid most, so the parts add up to the hit rate.
- To open Generate with a budget, set `requestedBudget(draft)`.
- When a message on screen contains names from the game, set `told`, so the model gets references instead.
- New kinds of reply go in `respond()`, with a full view and a bar view in `entries.tsx`.
- An answer lists the `figures` it shows. Its `estimate` flag decides whether it carries the "Base-game estimate" tag.
- The evaluation has one set of cases and one runner. At most 30 cases can run live, and it holds 30 now.

### Slice 16: Keep conversations on the device

- **Status:** merged in #676
- **Merge:** on green
- **Depends on:** Slice 15, Slice 18
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/src/studio/host.tsx`, `apps/emotiona/studio/src/studio/saved-history/**`, `apps/emotiona/studio/e2e/**`

Ask Studio now keeps each saved game's conversation on this device, with any proposal that is still waiting. New chat clears it, and so does deleting the game.

- **Where it is kept:** in the browser, one conversation for each account and saved game, for 30 days after the last use and at most 20 games. An unsaved game's conversation lasts as long as its tab and moves to the saved game on the first save. A copy made with Save as starts with the same conversation.
- **What comes back:** the messages, the cards and what the replies cost. Notes about earlier changes lose their Undo button, because Studio's undo history doesn't survive a reload.
- **Waiting cards:** Studio computes them again from the checked reply. A proposal or a choice is current only if the game hasn't changed. Otherwise it shows its earlier figures and changes, and Recalculate brings it up to date.
- **Never stored:** keys, sign-in codes, addresses, or a model's raw reply.
- **RTP questions:** "Where does my RTP come from?" now shows the RTP by symbol even when the model names no figure.

Rules:

- A new kind of entry needs a case in `conversation-codec.ts`, for writing and for reading. Check stored data like any outside input.
- Anything a person can act on is computed again from its reply. Never store or trust something that can be applied.
- Storing belongs to the session on the surface (`bindConversation`), not to the panel, so a reply is kept while the chat is hidden. End a session only with `surface.disposeSession()`.
- The Studio frame sets `surface.conversationScope`. A game's identity comes only from there.
- To move a conversation from Home into a created game, call `handOverConversation(from, to)` once the new session has its scope. It takes the cost along.
- A stored choice may have one option left. A live reply still needs two.

### Slice 17: Build a game from a description

- **Status:** merged in #631
- **Merge:** on green
- **Depends on:** Slice 11
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/src/model/**`

`buildNewGame` in `chat/new-game.ts` takes a validated new-game reply and returns a finished 5×3 line-wins draft, a refusal, or `cancelled`. It covers symbols, awards, reels, lines, Free Spins, Hold & Spin, target RTP and volatility through Studio's existing builders. A refusal says in plain words which part can't be built and names a starter game to offer instead.

Rules:

- Show `figureNotes` beside the figures. The instant figures measure the base game only and never the finished game's return.
- Show `leftOut`: the features the person asked for that the draft lacks.
- A reason that reaches the chat is a `Refused` with a sentence written for it. Never pass on a form's message.
- `cancelled` is not a failure and shows nothing.
- `round-budget.ts` counts the engine's steps for one feature spin. Update it when the engine's steps or `MAX_STEPS_V8` change.

### Slice 18: Describe a new game in Studio

- **Status:** merged in #674
- **Merge:** on green
- **Depends on:** Slice 13, Slice 17
- **Touches:** `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/src/studio/host.tsx`, `apps/emotiona/studio/e2e/**`

The card shows the grid, symbols, features, targets and Studio's instant figures. It also says what those figures leave out and which requested features the game lacks. Create as new game asks first if unsaved work would be lost. Replace this game is one undo step, and a saved game keeps its content until the person saves. For a game Studio can't build, the chat gives the reason and offers a template to start from.

Rules:

- Open a game from the chat only through `GameOpenerContext`. When it is null, hide the button. Pass `unsaved` when nothing else holds the game being opened.
- Draw a described game with `NewGameCard`, and pass its actions as children. It needs no open game.
- A chat action that swaps the whole game calls `draft.holdSaving("replaced")` right after its edit. Automatic saving then waits until the person saves or undoes it.
- Keep payout warnings in `payoutWarnings`, apart from `warnings`.
- A new kind of entry needs a case in both views in `entries.tsx`. If it waits for the person, give it the status "waiting" and add it to `openForCard` in `dock.tsx`.
- Rebuilding a card must keep its `cost`.

### Slice 19: Start from a prompt on Home

- **Status:** merged in #678
- **Merge:** on green
- **Depends on:** Slice 10, Slice 14, Slice 16
- **Touches:** `apps/emotiona/studio/src/studio/home.tsx`, `apps/emotiona/studio/src/studio/home.css`, `apps/emotiona/studio/src/studio/host.tsx`, `apps/emotiona/studio/src/chat/**`, `apps/emotiona/studio/e2e/**`, `docs/emotiona/studio-design/style-guide.md`

A game can now start from a sentence on Home. "Start from a prompt" opens Ask Studio over Home, and Create game takes the conversation along into the new game.

- **Button:** "Start from a prompt" sits beside New game, which stays the only main button. On a phone it has its own line below the heading. It also shows when there are no games yet and when the list can't load. `/` opens it too.
- **Panel:** it works like the chat in a game, with connecting, the model list, the example prompt, cancel, one retry and a refusal that offers a template. A request that needs an open game is refused in words.
- **Create game:** asks first if unsaved work would be lost. The new game opens with the conversation and its costs, pinned from 1200px, as the expanded bar below that, and as the sheet on a phone. A card shows the game's figures and "Run Optimize until" its target. Nothing starts by itself.
- **Discard:** steps back to the bar. Leaving Home drops the conversation there, along with any reply on its way.
- **Members:** nothing changes on Home, and nothing of the chat loads, while the chat isn't offered to them.

Rules:

- `createChatSession(null, …)` runs a conversation without a game. Whatever needs a game must return early there.
- Home's conversation is never stored. Hand it over once with `handOverConversation(from, to)`, after the new session has its storage scope.
- Whoever hands a new game to the host passes the conversation to `GameOpener.open`. The draft carries it as `initialChat`.
- The chat on Home stays in `.studio-home-chat`. It gives Studio's styles without those of Home's larger buttons.
- Keep the check that the chat is offered before anything of it loads. Slice 20 relies on it.

### Slice 20: Open the chat to members

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 4, Slice 5, Slice 12, Slice 19
- **Gates:** the owner completes parts A and D of the owner checklist, the confinement test and a security review of the whole chat pass, and a full live evaluation passes on OpenRouter's default model and on the worker
- **Touches:** `apps/emotiona/api/src/chat/**`, `apps/emotiona/studio/e2e/**`, `docs/plans/evidence/emotiona-ai-chat/**`

**Outcome** Every member can use the finished chat, with both sources working (Decision 10).

**Changes for members** Everything described in the slices above appears at once, in Studio and on Home.

The slice covers:

- The server's default, which now offers the chat to every account.
- The confinement test: at most 8 runs on the owner's included allowance, in the account from part A, of the way of running that the worker uses. It makes the four attempts from [the design](#text-that-carries-instructions), each asked directly and through a hostile symbol name. Without a model, also check from that account which files, networks and local services it can reach. A failure keeps the worker off every deployed site.
- A security review of the whole chat: the server route, stored keys, the OpenRouter connection and the worker.
- The two evaluation reports.

If the default model fails, the owner first chooses another default rule.

**Verify** A new member connects OpenRouter, starts a game from Home, edits it and asks a question. A member never reaches the worker. The owner tests the whole chat on a local Studio, as owner and as member, on desktop and phone. Members on production get it when the owner next promotes a release.

To undo, revert the slice. The chat closes to members, and their stored keys stay until they disconnect.

## Considered and set aside

- **Always propose, or always apply.** The first slows simple edits. The second lets a guess change the game.
- **Trusting the model's "exact" label.** A misread would be applied as if it were asked for.
- **More kinds of exact edit, such as names and Free Spins counts.** Each needs its own fixed form, and Free Spins alone has four counts. They come back as proposals first.
- **Letting the model return a whole game file.** It would choose numbers itself and could change fields nobody mentioned.
- **An inspector tab, only a bar, or only a column.** The owner chose a bar with a pin.
- **A key funded by the owner, or a key kept in the browser.** The owner carries no spending, and OpenRouter advises against browser storage.
- **The worker on the server, or a PC that calls out to the server.** The owner chose the PC, reached over the tailnet.
- **A full-page redirect to OpenRouter.** An unsaved game does not survive leaving the page.
- **Streaming, conversations saved on the server, and a prompt option in the New game dialog.** The first version needs none of them.

## Risks

- **Hostile text reaches the worker's tools.** Only the owner uses the worker until the confinement test in Slice 20 passes, and from then on each command line version is tested before use. Programs on the PC that accept local connections may stay reachable from the worker's account, so having no working tools is the main protection.
- **Antigravity's terms change or are read differently.** The owner's account could be suspended. The assistant design and the off switch limit this (Decision 12). OpenRouter keeps working.
- **The worker is too slow.** Slice 1 shows it before the build, and the owner chooses.
- **Free models are weak, busy or withdrawn.** In the live evaluation the newest one handled 8 of 27 requests, so the default is a paid model. The live list and clear messages help those who choose a free one.
- **The exact check is too strict.** Some plain requests become proposals. That costs one press and is the safe direction. New forms come only with tests.
- **The key store leaks.** Encryption, a separate secret, a prefilled spending limit and an expiry reduce the damage. Someone who controls the running server could still read keys.
- **Figures mislead on games with features.** They carry the estimate label and point to Optimize.
- **Stages break beside a pinned chat.** Slice 14 checks each one at the narrowest width.
- **Shared Studio files are busy.** Several plans edit the shell and the draft host. Check for open pull requests before starting Slices 9, 13, 14, 16, 18 and 19.
