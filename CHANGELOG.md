# Changelog

## 0.8.10 - 2026-12-28

### Fixed

- Radar now turns a person's request into a task: someone reporting a problem or asking for a fix, change or investigation in a watched channel is picked up, not only bot alerts and messages that tag Linear
- Radar reads the Slack threads and tickets a request links to before deciding, and replies only in the original thread

## 0.8.9 - 2026-12-17

### Changed

- The app opens faster: only the code the first screen needs runs at launch
- Web and desktop load 3.1 MiB less JavaScript up front; languages, the terminal and file panels load on first use
- Mermaid diagrams and syntax highlighting load their engines the first time they are needed
- Schedules are read from memory instead of from disk every second
- Opening a new folder no longer downloads the whole provider and model list again
- Very large repositories are watched for changes instead of polled with Git
- Closed menus and sheets no longer mount anything on phones, and sidebar rows re-render less
- Subagents nobody opened no longer keep their output in memory
- Import Session reads less of each Pi and OMP session file
- Git plugin installs skip old file history, and local plugins rebuild faster
- Quitting or restarting the daemon no longer waits on a client that stopped responding
- Web pages in the desktop browser pane can no longer use the microphone, camera, location or USB devices
- The desktop app runs on Electron 44.12.2, which shows the right local time in zones whose rules changed
- A panel that crashes shows the error inside that panel instead of the whole screen

### Fixed

- A Codex agent that closed its input pipe could take the daemon down
- Pages on other localhost names, like `evil.localhost` or `127.0.0.2`, could connect to the daemon
- A schedule ID could point at a file outside the schedules folder
- OpenCode runtime settings no longer appear in the daemon log, and invalid relay TLS or blank password environment values are rejected at startup
- "Transport not connected" crash when a host connection closed or was replaced
- Text typed while an earlier message was still sending was wiped
- Leaving New workspace while it was creating made a second workspace and agent
- A message sent as the connection dropped now says its delivery is unconfirmed
- Long OMP replies flooded the daemon and could end the agent, and a failed OMP start now reports at once
- One oversized line from an ACP agent no longer affects other chats
- Provider checks no longer probe workspace folders that were deleted
- Leap-day schedules more than a year ahead save
- A deleted workspace label came back after an edit, and a label with an invalid colour stopped the daemon from starting
- A terminal that reconnected stopped receiving output
- The running ring and tool-call shimmer drifted out of step
- The desktop browser's element picker selects the button under the pointer, and many open workspaces no longer pile up listeners
- Hovering sidebar rows kept closed chats in memory, and reloaded plugins kept their previous copy
- Android no longer crashes when backgrounded with a large workspace open

## 0.8.8 - 2026-12-01

### Added

- Radar: an Activity view that lists every task turn with the Slack replies and reactions it posted
- Radar: a ticket that is still waiting for details is set aside and read again, and a reply in the thread of a skipped or failed task queues that task again
- CSV and TSV files open as a table in the file pane
- Conversation rows in the sidebar show when you last sent a message
- Antigravity in the ACP provider catalog
- Agent thinking level is shown even when the model does not list it

### Changed

- Message timestamps are always visible in chat
- Archiving a workspace shows a spinner on its row
- The loader, status ring and tool-call shimmer run off the main thread during long turns
- The desktop app ships precompressed web assets, so a host-served web UI loads faster
- Phone photos are sent as downscaled JPEGs instead of full-size PNGs
- Reopening a chat no longer moves it to the top of the sidebar
- The mobile app opens faster after a cold launch

### Fixed

- Several hundred fixes across Claude Code, Codex, OpenCode, Pi, OMP and ACP agents, git and pull request views, terminals, chat, the composer and plugins
- Stop recovers Pi and OMP agents that stopped responding
- An ACP agent whose process exited while idle reopens on the next message
- Pressing Tab or Enter right after typing a slash command no longer picks a stale choice
- GitHub check annotations load again, and pull request links open the browser page
- A project added again with different capitalisation on macOS keeps its conversations
- Marking a workspace as read clears a failed agent's red dot and its finished terminals
- Background git fetches back off when they keep failing
- Plugin entries added to config.json by hand are kept when another plugin changes
- Long multiline drafts and long wrapped diff lines stay responsive
- Subagents that finish while the app is disconnected no longer stay "working"

## 0.8.7 - 2026-11-22

### Added

- Radar: a Where to run setting, so tasks run in the current directory or each in its own worktree and workspace
- Radar: choose the model tasks run on
- A Checks view on the Radar screen that lists the checks of every radar in one place

### Changed

- Up to ten tasks of one radar run at the same time
- Radar tasks run in the workspace you already have on the project instead of a separate Radar workspace
- Radar's Slack replies are shorter
- Radar keeps every task, and check history keeps the latest 30 checks for each radar

## 0.8.6 - 2026-11-13

### Added

- Radar: watch a Slack channel for a project and put an agent on bot-posted errors and tickets, with a reply in the thread, a pull request when the fix is clear, and a ✅ when the work lands
- Check now, look back 24 hours, pause, and a per-radar check history that shows why each message was picked up or skipped
- Radar in the sidebar, the command center, and the Sidebar appearance settings
- Find in chat with Cmd/Ctrl+F on desktop and web, with match case, whole word, and regular expression options

### Changed

- Automation runs keep their agent conversation; the Archive on finish option is removed
- Automation templates are offered on the empty Automations screen instead of in the create form

## 0.8.5 - 2026-10-27

### Added

- Find text in file diffs with match case, whole word, and regular expression options
- Optional follow-up prompt suggestions in the composer, configurable in host settings
- PDF previews in the file pane with zoom controls and fit-to-width viewing
- Discard changes buttons on file and folder rows in the diff view
- Option to exclude hidden files from workspace content searches

### Changed

- Cmd/Ctrl+N opens a new agent; Cmd/Ctrl+Alt+N opens a new workspace
- The file explorer hides dotfiles by default
- Tool call hover previews wait longer before opening

### Fixed

- Unwanted workspace content search matches from Git metadata and system files

## 0.8.4 - 2026-10-16

### Added

- Sentry plugin example for browsing issues, inspecting stack traces, and starting an agent to investigate or fix a bug
- Wide plugin dialogs and support for opening links in your browser

### Changed

- Closing an agent tab keeps its conversation available and remembers the closed tab after restarting
- The inbox digest automation starts enabled on fresh setups
- Updated addition and deletion colors in file diffs

### Fixed

- Claude conversation rewind with custom configuration directories and unanswered turns
- Claude context meter limits for custom models and usage reported late
- Background Claude subagent labels after streaming and daemon restarts
- Codex approval handling for repeated callbacks and declined commands
- Codex rewind on older versions and preservation of custom provider settings
- Missing file changes with custom Git diff settings, renamed files, or subdirectory workspaces
- New branches inheriting an upstream that could send their first push to main
- Directory searches timing out or blocking other searches
- Daemon startup with stale PID files and crashes when log output cannot be written
- Daemon memory growth after sessions close and excess watcher work in ignored directories
- Stalled encrypted relay connections remaining open indefinitely

## 0.8.3 - 2026-10-12

### Added

- Workspace search: find files by name or search their contents, with match case, whole word, regex, and include/exclude filters
- Find and replace in the file editor
- MCP servers tab in Claude Code and Codex settings showing each server's status and how to connect more
- Automations (formerly Schedules) gain a runs table, filters, and prompt templates
- Queued messages in the composer
- New agent button on sidebar workspace rows

### Changed

- The desktop app keeps your computer from idle-sleeping while a local agent is working

## 0.8.2 - 2026-10-08

### Added

- Gravity for Linux as a `.deb` package for Ubuntu, Debian, and Mint (x64)
- The download page picks the build for your platform and keeps the other one a click away
- Rename and archive conversations from the sidebar, with a confirmation when the agent is still running
- Caffeine mode: keep a Mac working with the lid closed, globally in Settings → General or per agent from the composer
- Text size zoom for the editor and terminal, with a desktop View menu entry
- Separate terminal text size setting
- Context budget option for Claude Code and Codex agents to set when automatic compaction kicks in

### Changed

- Collapsed the composer's agent controls into one settings menu with the mode control
- Terminal text defaults to 15 px
- Desktop release builds no longer run out of memory on CI

## 0.8.1 - 2026-10-01

- Gravity for Apple Silicon Macs is now signed and notarized by Apple. It opens without the Privacy & Security prompt, and future versions update automatically.
- Provider customizations and improved workspace controls.
- Fixed agent drafts crashing on duplicate catalog choices, duplicate workspaces and agents on retries, and out-of-memory errors from long tool histories.
- Fixed Android clipboard image pasting and the Android tablet model picker.
- Faster cold diffs and wrapped text measurement.

## 0.8.0 - 2026-09-22

First Gravity release.
