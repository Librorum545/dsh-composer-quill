# 续笔 · dsh-composer-quill

Ghost-text completion for the DSH composer: a few "next sentences" when a turn ends, the rest of your sentence as you pause. By default `Tab` accepts and `Esc` dismisses; sending stays your call. [中文](README.md)

![Demo: an empty composer offers the next sentence; typing draws the tail in grey; Tab accepts](docs/assets/demo.gif)

- **Stuck at the start**: a few next sentences after every turn, `←` `→` to cycle
- **Half-formed sentences**: type a start, the tail is filled in; a messy sentence gets a cleaned-up rewrite
- **Show it what you mean**: screenshots go to the model itself, anything you already typed is reused from history — no extra calls

```bash
dsh plugin --profile desktop add dsh-composer-quill
```

> If it helps you, give it a [Star](https://github.com/yugyq/dsh-composer-quill).

Press `Ctrl+R` once to reload the client; only a version that changed the host `index.js` needs a DSH restart.

Requests go through the model route you already configured: no third-party server, nothing reported. "Local" only means no extra hop — the last two turns and your draft are sent to your model provider, and masking is best effort over nine shapes.

## Four kinds of suggestion

Three cost a model call, usually one: completion asks again when the first answer does not parse, and next-message tops up when it gets a single candidate. History costs none.

**Next message**: several when a turn ends, `←` `→` to cycle. Also offered when you return to a Session you have talked in before.

**Completion**: appears when you pause; keep typing and it narrows until only the last few characters remain.

![Completion: what you typed in dark, the continuation in light](docs/assets/real-tail.png)

**Rewrite**: typos, broken punctuation, several requests crammed into one line — you get one tidied sentence, and taking it replaces the whole draft.

![Rewrite: typos and broken clauses tidied into one sentence, with the result shown on the chip](docs/assets/real-rewrite.png)

**History**: something you said before, taken straight from your own past messages with no model call, in milliseconds.

![History: mid-typing, the rest of a sentence you wrote earlier](docs/assets/real-history.png)

None of it interrupts you:

- after `Esc`, the same draft does not bring the suggestion back automatically; press the manual shortcut to reopen it
- a request in flight does not blank the screen; the previous suggestion stays, marked `· writing…`
- IME composition is never interrupted, and is not treated as a draft

## Keys

| Key | Effect |
| --- | --- |
| `Tab` | Take the current suggestion |
| `←` `→` | Cycle candidates, when a next-message prediction has several |
| `Esc` | Dismiss; the same draft will not bring it back automatically |
| `Ctrl+Shift+Space` | Ask for one now: the next message on an empty composer, completion with a draft; also reopens what `Esc` closed |

All three can be re-recorded in **Settings → Quill → Keyboard**. While a suggestion is showing, `Tab` belongs to it; to move focus, press `Esc` first and `Tab` returns to the Host; `Enter` is unaffected.

> **Changing these shortcuts is not recommended.** The default `Tab` / `Esc` / `Ctrl+Shift+Space` do not collide with the Host or with input methods; another chord may swallow ordinary typing or clash with an existing shortcut. If you do change one, the settings panel records the new chord and asks for confirmation in a dialog before saving.

## Install

Requires DSH `>=0.2.1-rc.2 <0.3.0` (a mismatched Host is refused at install time) and a model already configured in DSH. The plugin ships no model of its own; with nothing configured there are no suggestions.

```bash
dsh plugin --profile desktop add dsh-composer-quill                # from npm
dsh plugin --profile desktop add github:yugyq/dsh-composer-quill   # or from the repository
```

In the UI: **Settings → Plugins → Add plugin**, then `dsh-composer-quill`.

For running from source, checking which build is live, and making edits take effect, see [Development](docs/DEVELOPMENT.md). This is a third-party plugin with no affiliation with DeepSeek; if something breaks, open an [issue](https://github.com/yugyq/dsh-composer-quill/issues) with the relevant log lines.

## Settings

**Settings → Quill**: its own section in the settings navigation, not folded into General.

| Setting | Default | Meaning |
| --- | --- | --- |
| Keyboard: accept / dismiss / manual | `Tab` / `Esc` / `Ctrl+Shift+Space` | Recordable; a non-default chord asks for confirmation before saving |
| Next message | on | Suggests your next turn once a turn ends |
| Completion | on | Completes the draft and tidies it while you type |
| Mode | automatic | In manual mode, requests only happen on the manual shortcut |
| Ignore limit | 1 ignore | After that many ignored suggestions in a row, whole-draft rewrites pause and only tail completion remains; one acceptance restores them. Off / 1 / 2 |
| Capture suggestion tails | Off | When on, each suggestion writes one local log line: the first 60 characters of its tail, the draft length and hash, the rules build, and the short verb phrases (`跑一下`, `check`) taken from the previous assistant message. A request that offers nothing writes a `no-suggestion` row, an accepted suggestion writes a marker carrying the draft hash, and the three join on session + draft hash. **The draft itself is never written**, no assistant text is quoted beyond those short phrases, nothing leaves the machine, and the log rotates at 8 MB |
| Language | follow system | Once set, it is enforced; a draft in another language is rewritten wholesale |
| Pause | 120 ms | How long typing stops before a request, 80–2000 |
| Timeout | 20000 ms | Per-request ceiling, 3000–60000 |
| Model used by the plugin | follow the session | Which model writes the suggestions; the list comes from the routes DSH already has, and picking one does not change the session |
| Thinking | off | Higher thinking may be more accurate, and is also slower and dearer; **raising it is not recommended** |

Next message and completion are independent switches; turn one off to keep only the other.

**Why not raise thinking**: completion is a short-text, low-latency job. Deep thinking buys little there while making every suggestion slower and dearer; only a genuinely tangled whole-draft rewrite might benefit.

**Usage**: the panel shows today's and lifetime call counts, input and output tokens, and a cost converted to CNY, with a reset for the lifetime totals. Amounts are booked at the peak or off-peak price in force *when the call happened* (peak is UTC weekdays 01:00–04:00 and 06:00–10:00). The ledger is `<profile>/composer-quill-usage.json`, numbers only.

**Acceptance feedback**: accepting, dismissing, and sending without either are all counted, and reorder the next-message candidates.

Settings live in the browser's `localStorage`; nothing is sent anywhere.

## Privacy

- **No third-party relay**: completion requests use the model route configured in DSH. There is no server of this plugin's own and nothing is reported.
- **But content does leave your machine**: the last two turns, a style summary and your draft go to the model service you configured — usually a cloud one. This plugin does not control how that service stores or uses them.
- **Masking is best-effort**: before context leaves, nine credential shapes become `[redacted …]` — private key blocks, AWS `AKIA…`, GitHub `ghp_` / `github_pat_`, OpenAI `sk-…`, Stripe, Slack `xox…`, JWTs, `Bearer …`. Secrets outside those shapes are not recognized.
- **The draft is masked too**: a secret-shaped string in the draft becomes `[redacted …]` as well, and a rewrite carrying that marker is discarded — this run gives no suggestion rather than sending the secret out.
- **Attachments travel as descriptions**: an image or file in the composer is sent to this machine's Host as kind, name, size, and the upload receipt — the bytes never pass through this plugin and are never written by it. The Host decodes the image for a model that accepts images; a text file up to 8 KB is quoted whole, and a larger one contributes only its first three lines with the rest marked unknown.
- **Three local files**: diagnostics `composer-quill.log`, the usage ledger `composer-quill-usage.json` (counts and amounts only), and the suggestion cache `composer-quill-cache.json` (suggestion text, in plain text; delete it to clear). All three live in one state directory: `$DSH_PROFILE_DIR` when a profile is set, else `$DSH_HOME`, else `~/.dsh`. Tests and diagnostics can pin it with `DSH_COMPOSER_QUILL_STATE_DIR`.
- **Routes are authenticated**: the Host side requires this launch cycle's token or a same-origin browser request; the history route accepts the token only.

## How it works

- **Streaming**: completion runs over SSE, so the text grows as the model writes and `Tab` works at any point.
- **Two answer shapes**: a tail appended to the draft, or `REWRITE:` plus a whole sentence.
- **Context**: the last two turns, with older conversation as background only, plus one older row related to the draft.
- **Cache key**: draft, conversation version and settings. Same key, replay; changed key, discarded, so the same draft is never paid for twice.
- **Five local routes**: `/predict` for suggestions, `/history` for your own past messages, `/beacon` for diagnostics, `/usage` for the ledger, `/models` for the settings list.
- **Layout**: the suggestion layer sits inside the composer; wrapping and clipping are the Host's job.

Details in [Architecture](docs/ARCHITECTURE.md) and [Protocol](docs/PROTOCOL.md).

## Tests

322 unit checks and 91 browser scenarios, both in CI. The scenarios cover the real rhythms: fast typing, pausing for a suggestion, cancelling, switching Sessions, long-text layout.
```bash
npm test                          # 322 offline unit checks (including client.js freshness)
npm run test:ui                   # 91 browser scenarios (bundled simulator)
npm test -- --filter=transcript   # run one behaviour
npm test -- --list                # list every case
```

The live-machine scripts, audit probes and the simulator live in `dev/`; see [Development](docs/DEVELOPMENT.md).

## Not there yet

- **A Session the Host has not loaded**: no context, so next-message and history have nothing to work from; completion still works.
- **One- or two-character drafts**: mostly guesswork, and usually a whole short sentence.
- **Length ceiling**: suggestions clip at three lines, because the composer only grows that far.

## Diagnostics

Start with `<profile>/composer-quill.log`; one JSON object per line.

- `request` / `cache-hit` / `cache-miss`: whether a model was actually called; a miss records what went into the key.
- `result`: how many candidates came back; failures read `skipped` / `empty-thread` / `wrong-language`.
- `empty-reply`: the model returned nothing, with the cap and finish reason that were in force.
- `hydrated`: a stored suggestion was reused.
- `next-ungrounded` / `next-empty`: candidates unrelated to the Session, or none left.
- `model-override` / `reasoning-setting`: a model or thinking level chosen in settings was applied.
- `dock-state`: the full UI state at that moment — phase, candidate count, whether the draft was empty.

## License

[MIT](LICENSE)
