# Faked shell host

Two model tests drive the plugin's two halves:

| Test | Drives | Harness |
| --- | --- | --- |
| `test/service-lifecycle.tear.ts` | the real `Service.qml`, which counts and writes | `harness.qml` |
| `test/widget-render.tear.ts` | the real `BarWidget.qml`, which reads and draws | `widget-harness.qml` |

Nothing in the plugin is copied, patched, or re-implemented here. This directory
is the shell that the plugin runs inside during a test.

## Why it exists

`Service.qml` needs a running Omarchy shell. It reads the focused Wayland
toplevel, watches an idle monitor, spawns shell commands, reads and writes day
files, and answers IPC. Those are the parts that decide whether the plugin
loses a day of tracking, so a test that skips them tests nothing that matters.

The fakes answer every one of those requests, and none of them completes on its
own:

- A spawned command stays running until the test says it exited and with what
  code. That is how a slow, failing, or out of order command becomes a step in
  a sequence.
- A day file read stays outstanding until the test answers it, with a body or
  as a failure.
- The clock only moves when the test moves it.
- The plugin's four timers are stopped as soon as the instance exists, so a
  sample or a flush happens when the test fires one and never otherwise.
- No file is read or written, and no command runs. `Quickshell.execDetached`
  records its argv instead. The environment points at `/nonexistent`, so a
  mistake shows up as an obvious path rather than as a change to real data.

Together those make a trial reproducible, which is what lets `tear` shrink a
failure to its shortest form and replay it from a token.

## Layout

| Path | What it is |
| --- | --- |
| `qmlmods/Quickshell/` | Stand-ins for `Quickshell`, `Quickshell.Io` and `Quickshell.Wayland`: `Process`, `FileView`, `StdioCollector`, `IpcHandler`, `SystemClock`, `ToplevelManager`, `IdleMonitor`. |
| `qmlmods/ShellTest/` | `Bus`, which every fake registers with; `ShellStub`, the `shell` object the service loader injects; `BarStub` and `ServiceStub`, the `bar` and `bar.shell` the widget host injects. |
| `qmlmods/qs/Commons/` | `Color` and `Style`, the theme and layout tokens, fixed. |
| `qmlmods/qs/Ui/` | The shell types the widget extends and instantiates: `BarWidget`, `WidgetButton`, `KeyboardPanel`, `PanelKeyCatcher`, `PanelSeparator`. |
| `harness.qml` | Creates and destroys the real `Service.qml`, carries out one command at a time, and reports a snapshot of the plugin at rest. |
| `widget-harness.qml` | The same for `BarWidget.qml`, one instance per monitor. |
| `channel.ts` | Builds the engine, spawns it, and moves commands and snapshots over loopback HTTP. Both hosts sit on this. |
| `host.ts`, `widget-host.ts` | The two tear hosts: the command set and snapshot shape for each harness. |
| `engine/` | A 90 line QML engine host, built on first use. |

## What is faked on the bar side, and why

`Service.qml` needs shell services. `BarWidget.qml` needs shell *types*: it
extends `qs.Ui.BarWidget` and instantiates four more from `qs.Ui`, and both of
those modules are installed on an Omarchy machine at
`/usr/share/omarchy/shell/`. They are stubbed rather than imported, for one
reason each:

- `qs.Commons.Style` re-runs `hyprctl getoption` on startup and reads the
  theme's `shell.toml`; `qs.Commons.Color` reads
  `~/.local/state/omarchy/current/theme`. Both are shell state that would make
  a trial depend on the machine's current theme, and the `hyprctl` spawn is one
  more thing completing on its own inside a step. The stubs carry the real
  singletons' own defaults.
- `qs.Ui.KeyboardPanel` is a layer-shell `PanelWindow` that primes Wayland
  keyboard focus. There is no compositor in a test, and none of that decides
  what the popup contains. The stub keeps `open`, `close()` and the two
  `fitted*` clamps, whose bodies are the real ones, so the widget still has to
  fit its breakdown into a screen-sized box. The one narrowing is that the
  height clamp's inset is the padding without the card border, since the border
  comes from a theme-reading singleton.
- `qs.Ui.BarWidget` is the exception: the real base is plain QML with no shell
  services behind it, so the stub carries the same properties and the same
  `setting()` body rather than an approximation. `setting()` is how the widget
  reads `shell.json`, and a stub that resolved settings its own way would make
  every rendered-state assertion a statement about the harness.
  `test/shell-stub-drift.test.ts` fails if the installed shell's copy declares a
  property or function the stub is missing, so an addition upstream shows up as
  a test failure rather than as a setting that silently reads `undefined`. It
  skips itself when the shell is not installed.

`widget-harness.qml` also mirrors `plugins/bar/BarModel.js`: `entryId()` takes a
bare string entry as its own id, and `entrySettings()` is the layout entry with
`id` removed. That is the whole path from `shell.json` to what the widget
renders, so it follows the shell's two functions rather than paraphrasing
them.

## Why there is C++ in here

The plugin times everything through `Date.now()` and `new Date()`. QV4 will not
let either be replaced from QML: assigning `Date.now` is ignored, and
`Object.defineProperty` on it throws. A test that cannot move the clock cannot
decide whether a stretch of time was credited, and its results would depend on
how long each step happened to take.

`engine/main.cpp` installs `Date` as a context property, which shadows the
global one for every document the engine loads. The replacement delegates to
the real `Date` for everything except the current time, which it reads from
`Bus.now`. Instances are real `Date` objects, so `getHours()` and
`toISOString()` behave as they do in the shell. The engine is otherwise stock.

`host.ts` builds it with cmake on first use and pins `TZ=UTC`, because the
plugin files time under the local day.

## Commands

`host.ts` sends these to `harness.qml`:

| Command | Effect |
| --- | --- |
| `enable` / `disable` | Create or destroy the service instance, running its `Component.onCompleted` and `Component.onDestruction`. |
| `settle` | Exit the oldest running command of a kind with a given code. Kinds are the plugin's own argv labels: `wellbeing-maint`, `wellbeing-replay`, `wellbeing-write`, `wellbeing-webapp-scan`. |
| `answer` | Answer the outstanding day file read, with a body or as a failure. |
| `fire` | Trigger one of the plugin's timers: `sample`, `flush`, `readyFallback`, `webAppScan`. |
| `tick` | Move the clock forward. |
| `focus` | Change the focused toplevel. |
| `idle` | Set the idle monitor. |
| `config` | Replace the live shell config, which is how a `shell.json` reload reaches the plugin. |
| `ipc` | Call one of the plugin's IPC entry points by name. |
| `observe` | Snapshot only. |

`harness.qml` checks the plugin's timers against what it expects on every
enable. If `Service.qml` gains or loses one, the check fails rather than
quietly leaving part of the plugin undriven.

`widget-host.ts` sends these to `widget-harness.qml`:

| Command | Effect |
| --- | --- |
| `mount` / `unmount` | Create or destroy `count` widget instances, one per monitor, as the bar host does. Each is in the others' `moduleWidgets()`, so an IPC relay is real. |
| `settle` / `settleAll` | Exit the oldest running reader of a kind, or every one of them, with a given code and stdout. Kinds are the widget's own argv labels: `wellbeing-today`, `wellbeing-day`, `wellbeing-history`. |
| `fire` | Trigger one of a widget's timers: `poll` (30s disk re-read), `settle` (the 400ms re-read after a flush), `popupTick` (12s refresh while open). |
| `press` | Click one monitor's pill, left or middle. |
| `key` | Raise a `PanelKeyCatcher` signal on the focused panel: dismiss, step a day, jump to today. |
| `ipc` | Call `toggle`, `open`, `close` or `status`, as `qs ipc call` reaches them. |
| `config` | Replace the live shell config, which is how a `shell.json` reload reaches the bar. |
| `screen` | Resize the monitor, which is what makes the popup fall back to its Flickable. |
| `vertical` | Flip the bar between horizontal and vertical. |
| `service` | Whether `bar.shell.serviceFor` finds the tracking service at all. |
| `tick` | Move the clock forward. |
| `observe` | Snapshot only. |

## What the test asserts

[../service-lifecycle.tear.ts](../service-lifecycle.tear.ts) drives the gate,
the write queue and config reloads in any order, and checks these after every
step:

| Assertion | What it rules out |
| --- | --- |
| `nothing-before-verified-dir` | A read, write or detached command reaching the state dir before the maintenance sweep verified it. |
| `no-credit-before-load` | Time credited to a day record before its file was read back, which a later write would put over the fuller copy on disk. |
| `write-stdin-framed-and-closed` | A write command whose stdin is not exactly the record count it declared on argv, each record framed by a UTF-8 byte count that matches what the pipe carries, with stdin closed afterwards. A second dispatch onto a running writer leaves the stream short; a count taken before lone surrogates are replaced overstates the record; an unclosed stdin leaves a short writer waiting. The writer script refuses all three. |
| `no-queue-without-writer` | `writingKeys` left behind with no writer running, which the next failed write would re-queue from. |
| `credited-time-is-written-or-queued` | Tracked seconds that are neither on disk nor queued to be written. |
| `write-backoff-within-cap`, `a-failed-write-backs-off`, `a-failed-write-is-counted` | A failing writer retried every 15 s for the length of an outage, rewriting every queued day each time, or a backoff past the 5 minute cap. |
| `a-successful-write-clears-the-failure-count`, `a-successful-write-restores-the-cadence` | An old failure holding back the timer's writes after the disk is writable again. |
| `a-backed-off-tick-counts-down`, `a-backed-off-tick-spawns-nothing` | A flush tick inside the backoff window spawning a writer anyway. |
| `ignored-apps-dropped-on-load` | The screensaver's seconds surviving a day file that predates the ignore list. |
| `sample-interval-within-schema`, `idle-timeout-within-schema`, `history-window-within-schema` | A setting outside the bounds manifest.json declares, whatever the live config says. |
| `tracked-time-never-drops` | A reload, a layout change or midnight losing tracked time. |
| `a-sampling-interval-is-credited` | Time quietly not being counted. A sampling interval of use adds exactly that many seconds on top of what was already settled. |
| `idle-transitions-credit-nothing` | Crediting the stretch the session spent idle when input returns. |
| `no-credit-while-idle` | Counting an interval that the session slept through. |
| `counted-time-never-exceeds-waking-time` | Gross over-counting: a chunk credited twice, or one too long to account for counted anyway. A loose backstop behind the two idle assertions. |
| `ended-day-survives-rollover`, `ended-day-keeps-its-seconds` | Midnight dropping the day that just ended, or shrinking it. |

The `cover` thresholds on the test are a guard against it going quiet. They
fail the run if a drained queue, a credit landing mid-write, a re-queued write,
a deferred write, a flush tick held back by the retry backoff, a clamped
setting, a refused dir, an idle stretch, a return from idle or a midnight
crossing stops being reached. Two of these were added
after a planted bug slipped past: the weights had made the interesting state
too rare to reach.

Two assertions need care, and the comments in the test say why. `use` fires a
sample before it advances the clock, because a sample credits the time since
the previous one and the step's own interval would otherwise be
indistinguishable from any gap it inherited. And the short gap is weighted up
while idle, because a sample resets the clock a gap is measured from, so a
`use` during an idle stretch wipes the very gap that returning from idle must
not credit.

## What the widget test asserts

[../widget-render.tear.ts](../widget-render.tear.ts) drives config reloads, day
file reads, clicks, hotkeys and the midnight rollover against one and two
monitors, and checks these after every step:

| Assertion | What it rules out |
| --- | --- |
| `widget-never-writes-a-file`, `widget-never-spawns-detached`, `widget-spawns-only-its-readers` | The reader half of the plugin writing anything. A write here could race the service's atomic rename and lose a day. |
| `pill-text-matches-config` | The bar label disagreeing with `showLabel`, and a vertical bar drawing a label it has no room for. |
| `pill-always-has-content`, `pill-has-width`, `labelled-pill-is-wider` | The bar slot collapsing to nothing, or a label the bar would clip. |
| `pill-urgent-matches-goal`, `over-goal-matches-the-goal` | The icon going urgent without the day passing the goal, or staying calm after it did. |
| `history-window-within-schema`, `goal-within-schema` | A setting outside the bounds manifest.json declares, whatever the live config says. |
| `today-record-is-never-null`, `today-record-is-keyed-by-a-date` | An unreadable, truncated or absent day file leaving a popup with nothing to draw instead of an empty day. |
| `panel-open-agrees-with-widget`, `panel-has-a-content-box` | The panel mapped with nothing driving it, or shut while the widget thinks it is showing. |
| `selected-day-is-a-date-key`, `selection-never-past-today`, `selection-within-history-window` | The popup walking to a day there can be no file for, and drawing the empty result as if it were real. |
| `readers-stay-in-the-state-dir`, `readers-only-name-day-files` | A reader aimed at a file the plugin does not own. |
| `history-reads-only-the-week` | The history reader handed anything other than the seven days the week strip draws, ending on the day the clock said when it was spawned. Reading the whole state dir put a 60-file parse on the GUI thread for a strip that shows a week. |
| `no-duplicate-ipc-handlers`, `no-duplicate-clocks`, `one-snapshot-per-mounted-widget` | A second mount leaving two of everything on one monitor. |
| `unmount-leaves-no-timers`, `unmount-leaves-no-armed-timers`, `unmount-leaves-no-ipc-handlers` | A timer left re-reading day files for a widget that is no longer on the bar. |
| `ipc-open-opens-every-monitor`, `ipc-close-closes-every-monitor`, `ipc-toggle-settles-every-monitor` | A fleet-wide hotkey leaving one monitor showing the popup and another not. |
| `ipc-status-changes-nothing` | A report moving what it reports on. |
| `a-click-only-moves-its-own-monitor` | One keypress opening every screen's popup at once. |
| `ipc-status-*-agrees` | The IPC report disagreeing with what the bar is showing. |
| `opening-the-popup-flushes-first` | The popup drawing whatever the last write left behind. The readers have no file watch. |
| `opening-without-a-service-still-reads` | A popup that refuses to open, or waits on a flush that will never come, when `Service.qml` failed to start. |

Two of these failed on the suite's first runs, and both are now fixed in the
plugin:

- `history-window-within-schema` — `BarWidget.qml` clamped the floor of
  `historyDays` and not the ceiling, where `Service.qml` runs the same setting
  through `intSetting("historyDays", 14, 7, 400)`, the schema's own bounds. A
  `shell.json` asking for 99999 left the two halves of one plugin disagreeing:
  the service pruned day files past 400 days while the popup still walked back
  past them. The widget now clamps both ends.
- `ipc-toggle-settles-every-monitor` — the `open` and `close` entry points
  broadcast idempotent setters, so they always settled the whole fleet.
  `toggle` broadcast a per-instance flip, so from a fleet made mixed by a click
  it inverted each monitor: the hotkey closed the popup you were looking at and
  opened it on the one you were not. `toggle` now asks whether any monitor is
  showing the breakdown and broadcasts the matching setter.

## Running

```sh
bun run test:tear:service                     # 200 runs against Service.qml
bun run test:tear:widget                      # 200 runs against BarWidget.qml
npx tear test test/widget-render.tear.ts --runs 200 --record .tear-record/widget-render
npx tear view .tear-record/widget-render      # step through the recording
```

The first run builds `engine/` and takes a few seconds longer. It needs cmake
and the Qt 6 Gui and Qml development files.
