# Forgesight

Forgesight is a GitHub notifications inbox for people who rely on Github notifications to know what's going on in work and OSS repos.  It's designed to be a much better UI than the standard Github notifications dashboard, does smart filtering and grouping of notifications to cut down on overload caused by PR volume and agent/bot activity, and makes it faster to skim and clear out notifications without having to open up numerous PR and issues in separate tabs.  

Forgesight is a self-hosted Bun service with a web UI, and should be easily deployable and configurable for your own account and repos you care about.

![The Updates section filtered to one repo, with a PR's description and new comments in the preview pane](docs/images/inbox.png)

## Why

I have lived inside of the Github notifications dashboard for years.  Originally, it was just OSS repos: the Redux org, other libs I've worked on, and the long tail of repos and threads I've commented on or subscribed to over the years.

When I switched to a company that also used Github for our work repos, that made the notifications dashboard more critical - I've relied on those notifications to see what teammates are working on and how our codebases are evolving over time.

I've always had complaints about the Github notifications UI.  You get new notifications any time there's a bot comment, there's no inline preview of comments or changes, the filtering options are poor, and reading any thread meant opening a bunch of new tabs. Still, it sufficed.

This was mostly sustainable, until AI agents and software factories cranked up the PR volume to an unsustainable level. Just within the last couple months, I went from 20-30 notifications overnight, to 200-300.  Worse, having dozens of open agent PRs also meant constant automated rebases as PRs merge, and that meant _every_ PR was refreshed as a notification multiple times a day.  I literally could no longer keep up with what was going on.  I found myself doing nothing but clicking "Done" hundreds of times, and yet not getting any understanding of what was actually being worked on or what was changing.  Additionally, some of my team's PRs were clearly grouped together in related workstreams, but I didn't know how those related to each other.

So, I got fed up and finally built my own Github notifications dashboard :)  It's designed for _my_ workflow, and helps me actually clear out the backlog of open notifications and quickly read through what's actually going on in the PRs and issues I care about.

### How It Works

Forgesight reads the timeline behind each notification and decides what actually changed:

- **Waiting, Updates, and Hidden sections.** Review requests, mentions, replies on your threads, and your own open PRs go to Waiting. Other new human activity goes to Updates. Pushes, merges by others, and bot-only activity go to Hidden.
- **Workstreams.** In repos you opt in, stacked PRs and related PRs are grouped into one row, with a short LLM-written summary of what the stack does. You can mark a whole stack Done, snooze it, or mute it at once.
- **Rebase detection.** When a force-push only rebased a PR and didn't change its diff, Forgesight shows one "rebased" line instead of treating it as new work.
- **Review bot findings.** DiffLoupe and CodeRabbit comments are parsed into findings with severity and status. A new blocker or should-fix finding on a PR you review moves it to Waiting, and you can copy the findings as Markdown.
- **Done, Snooze, and Mute.** Done and read sync back to GitHub. Snooze and mute are local. Every action can be undone until it's sent.
- **Live updates.** Open tabs update as the worker polls, with no reload.
- **Keyboard first, mouse too.** `j`/`k` to move, `e` for Done, `s` to snooze, `?` for the full list. Every action also has a button.

## Quick start

You need [Bun](https://bun.sh) 1.4 or later.

```bash
git clone https://github.com/markerikson/forgesight.git
cd forgesight
bun install
cp .env.example .env
bun run db:migrate
bun run dev:all
```

Open http://127.0.0.1:4630. `dev:all` starts the worker and the web app together, and stops both on Ctrl+C. The first poll backfills the last 90 days of notifications, so the inbox fills in gradually.

### GitHub token

Forgesight uses `GITHUB_TOKEN` from `.env` if it's set, and `gh auth token` otherwise. A classic personal access token needs these scopes:

- `notifications`: read notifications and mark them read or done
- `repo`: read PR and issue timelines, including private repos
- `read:org`: see review requests made to your teams

### Workstream summaries (optional)

Set `ANTHROPIC_API_KEY` in `.env` to get workstream names and summaries. Without it, workstreams still group, but use generated names and no summary. Spend is capped at $2 per UTC day by default (`llm.dailyCapUsd`).

### Config file

The config file is optional. Forgesight reads `$FORGESIGHT_CONFIG` if set, else `$XDG_CONFIG_HOME/forgesight/config.jsonc` (usually `~/.config/forgesight/config.jsonc`). Data (`inbox.db` and `backups/`) lives in `$FORGESIGHT_DATA_DIR`, else `$XDG_DATA_HOME/forgesight` (usually `~/.local/share/forgesight`).

A minimal config that turns on workstreams for one repo and keeps GitHub writes local while you try it out:

```jsonc
{
  "repos": {
    "reduxjs/redux-toolkit": { "view": "overview" }
  },
  "outbox": { "dryRun": true }
}
```

The worker reads config at startup. Restart it after editing.

## Using the inbox

![A PR of mine in Waiting, with its CodeRabbit findings listed in the preview pane](docs/images/findings.png)

The left sidebar lists the sections and your repos with counts. Click a repo to filter to it. The middle column lists threads. The right pane previews the selected thread: its activity grouped into rounds, the PR or issue description, linked PRs and issues, and any review bot findings. Bot comments are collapsed into one line per group; press `x` to expand them.

The preview starts in "New only" mode. Comments you've already seen fold down to a header line or an "N earlier comments" line, and new comments are highlighted below a "Last visit" marker. Old comments that were edited since your last visit are tagged. Press `]` and `[` to jump between new comments, and `c` to switch between new only and all comments. On long threads, older comments may not be loaded yet; click Load to fetch the full timeline.

Each thread and workstream has its own URL (`/owner/repo/123`, `/ws/...`), so you can bookmark it or open it in a new tab.

### Sections

| Section | What lands there |
| --- | --- |
| Waiting | Review requests for you, new mentions, new human replies on threads you authored, reviewed, are assigned to, or took part in, your own open PRs with new activity, and new serious bot findings on PRs you review |
| Updates | Anything else new that a human did: comments on PRs you follow, new issues and discussions by others |
| Snoozed | Threads you snoozed, until the snooze ends |
| Hidden | Threads with nothing new worth showing: pushes and rebases only, PRs others merged or closed with no new comment, bot-only activity, closed issues you never took part in |

A review request stops counting as Waiting after 7 days with no activity (`ranking.reviewRequestMaxAgeDays`). Once your own PR or issue is closed, only a mention or a review request keeps it in Waiting.

### Actions

| Key | Action | Syncs to GitHub? |
| --- | --- | --- |
| `e` | Done | Yes, marks the thread done |
| `s` or `z` | Snooze, or unsnooze | No |
| `m` | Mute or unmute. Muted threads stay hidden unless you're mentioned or asked to review | No |
| `Shift+M` | Mute and unsubscribe | Yes, unsubscribes from the thread |
| `u` | Keep unread, or mark read | Mark read only (GitHub has no "mark unread") |
| `Shift+Z` | Undo the last change | Cancels writes not yet sent |
| `Shift+R` | Check GitHub now | |

Selecting a thread with new activity marks it read. Undo restores the local state and drops any GitHub write that hasn't gone out yet. A write that already went out stays on GitHub. The status bar's Undo menu lists recent changes.

Navigation:

| Key | Action |
| --- | --- |
| `j` / `k` (or arrows) | Next / previous thread |
| `Space` | Next thread |
| `n` / `p` | Next (older) / previous round in the preview |
| `]` / `[` | Next / previous new comment |
| `c` | New only: fold old comments, or show all |
| `o` or `Enter` | Open on GitHub |
| `x` | Expand or collapse bot groups in the focused round |
| `g w`, `g u`, `g s`, `g h` | Go to Waiting, Updates, Snoozed, Hidden |
| `?` | Show all shortcuts |
| `Esc` | Close a menu or overlay |

### Snooze

`s` opens a menu. Pick by number, or with `j`/`k` and `Enter`:

1. 3 hours
2. Tomorrow 9:00
3. Monday 9:00
4. Until someone replies
5. Tomorrow 9:00 or when someone replies

Draft PRs also get "Until ready for review". Times use your browser's time zone. A comment or review from someone else ends a "replies" snooze early. Bot comments and your own comments don't.

### Workstreams

Set `"view": "overview"` on a repo to group its open PRs into workstreams. Forgesight groups PRs when:

1. one PR's base branch is another PR's head branch (a stack),
2. they share a base branch that isn't a trunk (`main`, `master`, or your `trunks` setting),
3. they match a `workstreams.groups` rule in your config, or
4. the same author opened them with the same title or the same title prefix.

A single PR with none of these links stays a normal row.

A workstream row shows the name, member count, authors, state counts, finding badges, and a summary. `l`/`h` (or right/left arrow) expand and collapse it. On a selected workstream, `e` marks every member Done, `s` snoozes it, and `m` mutes it. The row also has buttons to rename it (or double-click the name), merge it into another workstream, and set its priority to Normal, Low, or Muted.

The summary is written from the member PRs' titles and descriptions only, not their diffs or comments. It updates when those change.

Rebase detection also runs only on `overview` repos. For each force-push on an open PR, the worker compares the PR's diff before and after. If only the base moved, the push shows as one "rebased" line and doesn't start a new round of activity. Use `rebaseIgnore` for generated files that rebases rewrite.

### Repo views and modes

Each repo has a `view` and a `mode`:

- `view: "triage"` (default) lists threads one by one. `view: "overview"` adds workstreams and rebase detection.
- `mode: "normal"` (default) reads full timelines. `mode: "simple"` uses a cheaper query and shows only human comments and mentions of you; everything else is hidden. `mode: "full"` also tracks every open PR in the repo, not just ones you get notifications for.

### What syncs to GitHub

Done, mark read, and unsubscribe go into an outbox, and the worker sends them to GitHub. With `"outbox": { "dryRun": true }`, the outbox records them as completed without sending. They are not sent later when you turn dry run off. The status bar shows "Outbox dry run" while it's on.

The worker also checks GitHub every 15 minutes for threads you marked done on github.com or in the mobile app, and applies them locally.

GitHub sometimes brings a Done thread back for activity Forgesight hides, like a push or a bot comment. `outbox.autoDone` controls what happens then: `"log"` (default) records it without sending, and `"send"` marks it done on GitHub again.

## Configuration reference

All keys are optional. Defaults are in [`src/config/defaults.ts`](src/config/defaults.ts).

| Key | Default | What it does |
| --- | --- | --- |
| `me` | the token's login | Your GitHub login |
| `repos` | | Per-repo settings, keyed by `owner/repo`. `"*"` sets defaults for every repo |
| `repos.*.view` | `"triage"` | `"triage"` or `"overview"` (workstreams and rebase detection) |
| `repos.*.mode` | `"normal"` | `"simple"`, `"normal"`, or `"full"` |
| `repos.*.trunks` | `["master", "main"]` | Base branches that don't make PRs a stack |
| `repos.*.rebaseIgnore` | `[]` | Globs for files a rebase may change |
| `repos.*.subscribedIssueComments` | `"hidden"` | Where comments go on issues you only subscribe to: `"hidden"` or `"updates"` |
| `repos.*.workstreams.groups` | `[]` | Extra grouping rules: `{ name, titles?, branches?, authors? }` |
| `repos.*.digests` | on for `overview` repos | Activity digest above the Hidden list |
| `repos.*.areas` | React and processing-performance areas for `replayio/backend` | Topics flagged under "In your areas" in digests: `{ id, label, strong?, weak?, describe }`. `strong` keyword matches always count; `weak` matches count when the model agrees |
| `bots`, `contentRules` | built-in list | How bot and agent comments are shown: `hidden`, `collapsed`, or `show`. A rule with the same `id` as a default replaces it |
| `ranking.reviewRequestMaxAgeDays` | `7` | When a quiet review request stops counting as Waiting |
| `polling.backfillDays` | `90` | How far back the first poll reads |
| `polling.doneSyncMinutes` | `15` | How often to pick up Done from github.com |
| `rebase.enabled` | `true` | Rebase detection on `overview` repos |
| `outbox.dryRun` | `false` | Record GitHub writes without sending them |
| `outbox.autoDone` | `"log"` | `"log"` or `"send"` |
| `server.port` | `4630` | Web app port |
| `server.allowedHosts` | `["localhost", "127.0.0.1"]` | Host headers the web app accepts |
| `llm.dailyCapUsd` | `2` | Daily cap on summary spend |
| `llm.tasks.workstreamSummary.model` | `"claude-haiku-5-5"` | Model for workstream summaries |
| `llm.tasks.digest.model` | `"claude-haiku-5-5"` | Model for activity digests |

## Self-hosting

The web app has no login. It listens on 127.0.0.1 only. Reach it over an SSH tunnel, a private network, or a reverse proxy that adds auth, and add the hostname to `server.allowedHosts`.

`scripts/deploy.ts` builds locally and deploys over SSH. On the server, pm2 runs `forgesight-worker` and `forgesight-web` from `ecosystem.config.cjs`. The server needs Bun 1.4+, pm2 (Node), and rsync.

Deploy settings come from environment variables or a gitignored `.deploy.env` (`KEY=value`, `~/` is expanded):

- `DEPLOY_SERVER` (required): the SSH target
- `DEPLOY_DIR`: install path, default `/opt/forgesight`
- `DEPLOY_ENV_FILE`: local secrets file uploaded by `--sync-env`, default `.env.production`
- `DEPLOY_CONFIG_FILE`: local config file uploaded by `--sync-config`

First deploy:

1. `cp .env.production.example .env.production` and fill in `GITHUB_TOKEN` and `ANTHROPIC_API_KEY`.
2. Write a server config with `"outbox": { "dryRun": true }` and point `DEPLOY_CONFIG_FILE` at it.
3. Stop any other Forgesight worker polling the same GitHub account.
4. `bun run deploy:full`. The worker creates the database on its first poll. The web app returns 503 until then.
5. Run `pm2 startup` once, and add a nightly backup: `30 3 * * * cd /opt/forgesight && ~/.bun/bin/bun scripts/backup.ts >> data/logs/backup.log 2>&1`.

After that, `bun run deploy` ships code only. Each deploy checks that the tree is clean, runs typecheck, lint, and tests, backs up the database as `inbox-pre-deploy-<sha>-<time>.db`, restarts the worker (which runs migrations) and then the web app, and waits for `/api/health` to report the new commit. `--skip-checks` and `--allow-dirty` skip the first two steps.

Operations:

- `pm2 logs forgesight-worker`. `pm2 stop forgesight-worker` stops all GitHub reads and writes.
- `bun scripts/backup.ts [--tag <tag>]` writes `backups/inbox-<tag>.db` and checks its integrity. It keeps 14 dated and 5 pre-deploy backups. `bun run backup:pull [dest]` copies them to `~/forgesight-backups/`.
- `bun run rederive` rebuilds views from stored data without calling GitHub. It's safe while the worker runs.
- If GitHub rejects the token, the worker stops calling GitHub and the status bar shows "GitHub auth failed". Upload a new token with `bun run deploy:full` or edit `.env`. The worker picks up the change within a tick.

To roll back a deploy that ran no migration, check out the good commit and run `bun scripts/deploy.ts --skip-checks`. If a migration ran, stop both processes, restore the pre-deploy backup in `$FORGESIGHT_DATA_DIR`, and then deploy the good commit:

```bash
pm2 stop forgesight-worker forgesight-web
cd "$FORGESIGHT_DATA_DIR"
mv inbox.db inbox.db.bad && rm -f inbox.db-wal inbox.db-shm
cp backups/inbox-pre-deploy-<bad-short-sha>-<time>.db inbox.db
```

## How it works

The worker polls GitHub notifications, fetches each subject's timeline, and stores raw data in SQLite. A pure pipeline in `src/core` turns that data into views: it classifies events, groups them into rounds, sorts each thread into a section, builds workstreams, and checks force-pushes for rebases. The worker writes the views back to SQLite and sends outbox writes to GitHub. The web app reads the database read-only and pushes changes to open tabs over server-sent events.

- `src/core`: the pipeline. No package imports, no Bun, Node, or DOM APIs, and no clock or env access. Lint and `src/core/tsconfig.json` enforce this.
- `src/config`: config schema, defaults, and loading
- `src/github`, `src/store`, `src/worker`: GitHub client, SQLite access, and the polling loop
- `src/llm`: workstream summaries
- `app/`: Timber (`@timber-js/app`) routes, thin adapters into `src/server`
- `src/server`: request context, guards, and handlers
- `src/web`: the client UI and its RTK Query store
- `scripts/`: dev, deploy, and backup scripts

The web app returns 503 until `bun run db:migrate` or the worker has brought the schema up to date. It only accepts loopback `Host` headers or ones in `server.allowedHosts`.

## Development

```bash
bun run dev:all           # worker + web app
bun run dev               # web app only, against the existing database
bun run worker            # worker only; --once for one poll, --no-github to skip GitHub calls
bun run build             # production build into .timber/dist
bun run start             # serve the production build
bun test src
bun run typecheck
bun run lint
bun run fixture:record owner/repo#123 [--name case-name]   # record a pipeline test fixture
bun run inspect           # inspect stored subjects and views
```
