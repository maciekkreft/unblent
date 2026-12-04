# Changelog

All notable changes to Unblent for Mac are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.11.0] — 2026-12-04

### Added

- A Thought record sheet in the journal, based on Feeling Good by David Burns. Pick
  Thought record from + Add sheet and write the situation and the automatic thought, pick
  the feeling it brought and how strong it was, choose the thinking trap the thought falls
  into, then write a balanced thought and rate the same feeling again. Done folds it into
  a short card, such as "Anxious 80% → 35% · Should statements". A day can hold
  several, and every change can be undone.
- A feeling picker for the thought record: type a feeling or choose one from a grid, and
  set how strong it is with a slider.
- A suggested thinking trap. Once you have written a thought, the Thinking traps
  evaluator suggests which trap it falls into, marked Suggested, or Not sure when it is
  not sure; you choose the trap yourself. On a Mac that is not connected it runs with Kev
  in Ollama by default, offline and free.

### Changed

- When you ask the chat about "the open book" while the Journal is in front, it now also
  knows which other books are open in your tabs.
- Thinking traps now has the ten thinking traps from Feeling Good. A Mac that got the
  earlier list of six with the app, and never changed it, shows the ten too; a list you
  changed stays yours. The marks it gave before the update no longer show: on past days
  they stay hidden, and in a note a line gets a new mark when you finish it again.
  Nothing is deleted.
- The Usage tab starts the week on the day your language uses and counts time spent
  reading a long page.

## [0.10.0] — 2026-11-20

### Added

- A Journal prompts sheet in the journal. Pick a set of questions from + Add sheet and
  answer each one under the day's text. A day can hold several sets, such as one in the
  morning and one in the evening. Earlier days keep the questions they were answered
  with, even after you change the set.
- Ten starter sets, each based on a well-known book, such as The Seven Principles for
  Making Marriage Work, The Happiness Trap, Self-Compassion and Atomic Habits. The
  questions are written in our own words, and every set is yours to change or delete.
- A Prompts tab in Settings to write your own sets: name, occasion, the book a set is
  based on, and its questions, which you can add, reorder and remove. Every change can
  be undone.
- A built-in evaluator, Answers the prompt. When an answer seems to be about something
  other than its question, a small question mark appears beside it and the question is
  shown again under it. Nothing is shown when the answer fits. On a Mac it runs with
  Kev in Ollama, offline and free.
- The chat can read your journal prompts and answers. Turn this off in Settings under
  What the chat may read.

### Changed

- Removing the last task from an Eisenhower Matrix leaves the empty matrix on its day.
  Only Remove from this day takes the matrix away.
- Copying from a redlined text can copy only the commented passages, each with its
  comment.

## [0.9.0] — 2026-11-15

### Added

- An Eisenhower Matrix sheet in the journal. Add tasks and sort them by urgent and
  important into Do, Schedule, Delegate and Drop. Drag tasks between places and reorder
  them, or move them with the keyboard, including Vim shortcuts. Tick completed tasks,
  edit their words or remove them with the trash icon. Every change can be undone.
- Suggested places for tasks, using the built-in Eisenhower evaluator's questions about
  urgency and importance. Suggestions stay marked until you place a task yourself.
- A new day's matrix carries forward unfinished tasks from the last matrix. Done folds
  it into a card showing what to do today; Reset clears it to start again. Past days
  stay available to read, and the chat can look up your matrices.

### Changed

- The Eisenhower Matrix and Wheel of Life use “Remove from this day” for the button
  that removes the whole sheet. Undo brings it back.

## [0.8.0] — 2026-11-11

### Added

- A Usage tab in Settings that shows where your time in Unblent goes: the total for the week,
  the last 30 days or since you started, tiles sized by the time in each part (Journal,
  Reading, Highlights, Notes, Chats, Evaluators, Choice Points and Values), minutes per day,
  and a calendar of every day you used it. Click a part to follow it in all three pictures.
  Only which part you were in and for how long is counted, never what you write or read, and
  the counts stay on your Mac. Share usage statistics, below the charts, is off until you
  turn it on, and the tab works the same either way.

## [0.7.0] — 2026-11-09

### Added

- The Wheel of Life, a new journal sheet. Rate eight areas of your life (Health, Work, Money,
  Family, Love, Friends, Growth and Fun) for how they are and how you want them, on a scale
  from 1 to 9 in three sections of three: first decide low, middle or high, then the step.
  Each area is a bar, filled up to Actual, lighter up to Wanted, with a line at Wanted. Then
  choose the areas you will focus on. Done folds it into a card with the wheel, the areas you
  chose, and the next step you wrote for each. A new wheel starts as a copy of your last one,
  so you can fill it in over several days; Reset empties it. It works by mouse or by keyboard,
  with Vim keys if you have them on, works offline, and costs nothing.
- Five optional questions behind each score of the Wheel of Life. Press an area's arrow, or
  Enter on it, to say what a 1 and a 9 look like for you, what makes it this number and not
  lower, what keeps it from being higher, and what would move it one point closer to Wanted.
  An area with an answer shows a filled arrow, and on an earlier day you read what you wrote.
  With Vim keys on and the questions open, j and k walk from an area through its boxes to the
  next area and back. Delete, Reset and Undo keep the answers. The answers stay in your
  journal; neither the chat nor an evaluator reads them.

### Changed

- Today's journal page has one + Add sheet row in place of a row for each sheet. It opens a
  list with a line about each sheet and what it comes from, so a day shows only what you add
  to it. Your values and the Wheel of Life leave the list while they are on the day.
- A Choice Point or Your values box that takes the keyboard below the fold now scrolls into
  sight.

### Fixed

- What you type in a new note right after the app opens is no longer lost while your notes
  are still loading, and pressing Enter on New note that early puts you in the note.

## [0.6.0] — 2026-11-06

### Added

- Reading aloud, on your own Mac. Download the Kokoro voice once in Settings › This device,
  and books are read aloud offline, at no cost. Point at a paragraph and click the speaker
  in the margin to hear it, or press Read page in the footer. The paragraph being read is
  tinted and the word being said lights up.
- Highlights and comments on past journal days, with Copy, Copy link and Remove. Following a
  link to one opens that day at the passage.
- A comment on any highlight in a book.
- In a chat, with Vim keys on, a cursor in the answers. It moves as it does in the book
  reader, and `v` and Enter mark a passage.
- In a chat, the lookups of journal day text and of books now link to what they read.
- With Vim keys on, `dd` then `p` or `P` brings back a deleted note, chat or book in a new
  place.
- The Books shelf keeps the order you set.

### Changed

- A selection is a highlight as soon as you make it, with no button to press. Both of its
  ends have handles you can drag, with a finger or a mouse, and Undo takes back each move.
- Your values shows one mark per line. It is red and names each value the line goes against,
  green when the line serves a value, and uncolored when it can't tell.
- A folded Choice Point shows all four boxes, read only, with the marks on each line.
- A Choice Point can be deleted again, with the Delete button to the left of Done. Undo
  brings it back.

### Fixed

- Selecting text with a finger no longer jumps to everything above where it started. This
  applies to books and to chats, including across two lines.

## [0.5.0] — 2026-11-03

### Added

- Checks on your writing, made on your own Mac. Each line of a Choice Point gets a mark,
  your values and their examples are checked, with the evaluators you choose in Settings. The checks come from the Kev decision model in
  [Ollama](https://ollama.com): no account, no key, no cost, and nothing leaves your Mac.
  Run `ollama pull kev:0.8b-mlx-bf16` (Ollama 0.40.4 or later).
- The Mac app is now the same app as app.unblent.com, with the same panels, Settings and
  layout. Only signing in differs: the Mac has its own account, connected to the website
  from Settings › Account.
- Values: your own list of values, kept by day, shown on each journal day.
- Evaluators, in Settings › Evaluators: Goal Type, Value Type and Value Example come with
  the app, and Your Values is built from your values. Write your own: a name and yes/no or
  pick-one questions.
- Generators, written by the chat model in Ollama: a suggested value under a value that
  was marked red, a one-sentence summary of each past journal day, and a title for each chat.
- Settings › Your account › Evaluating chooses who makes the checks, the same way the chat
  is set up: Provider (Ollama on this Mac, or Jev with your own key), then Model, any model
  downloaded in Ollama, Kev first. Settings says when Ollama is not running or Kev is not
  downloaded, and how to fix it.
- Hashtag checks in notes and journal days. Write a line such as
  `Things on my mind tonight #in-my-control`, and every line you finish in the paragraph
  or list below it gets the answer's icon and name at its end. A hashtag names one of your
  evaluators by its name, with hyphens for spaces; several hashtags give several answers,
  and a hashtag that names no evaluator stays grey. In my control, Thinking traps and
  Fact or story come with the app.
- Typing `#` on a line in a note or a journal day lists your evaluators, so you can pick
  one by name.
- Enter at the end of a hashtag line starts a list below it, so each line you write there
  is checked.
- Settings › This device › Beta releases, in the Mac app, offers test builds of the next
  version as updates.

## [0.4.1] — 2026-10-31

### Changed

- The Notes list no longer has a Highlights row. Your highlights stay in the book, where
  you made them, and you can still copy or remove each one there.

### Fixed

- Highlighting in books works again. On some Macs, dragging over text with the mouse
  or trackpad made no highlight.

## [0.4.0] — 2026-10-30

### Added

- Chats. Ask questions about the book you are reading, your notes, your highlights and
  your journal, and the answer can look up the chapter, the note or the day it needs.
  Answers come from [Ollama](https://ollama.com) running on your own Mac, with the
  gemma4:e4b-mlx model by default: no account, no key, no cost, and nothing leaves your Mac, so it
  works offline. Install Ollama, run `ollama pull gemma4:e4b-mlx`, and open Chats.
- Settings › Your account chooses where answers come from: Ollama on this Mac, with
  any model you downloaded, or Anthropic with your own API key. When Ollama is not
  running, Settings and the chat say so and offer Try again.

## [0.3.0] — 2026-10-29

### Added

- A Choice Point sheet on every journal day, the tool from acceptance and commitment
  therapy that Russ Harris describes in *ACT Made Simple*. Under the day's text, *New
  choice point* opens a sheet with four boxes: the situation, the thoughts and feelings it
  brought up, what you did when hooked (away) and what you did or could do unhooked
  (towards). Done folds it into a card; a card opens again with a click. Works offline,
  with no account.

## [0.2.4] — 2026-10-25

### Added

- Numbered lists that keep their own numbering, checklists you tick with a click or
  Ctrl+Enter, and quotes drawn with a bar, in notes, the journal and every other place
  you write. A line starting with "-" shows a dash, and one starting with "*" a dot.
- Web addresses in notes, Highlights and the journal are links. A click opens one in your
  browser, and so does gx with Vim keys.
- With Vim keys on a journal day, j and k move from the day's text down to the values and
  the choice points and back; Enter opens a card, o adds a choice point, and j and k move
  between the boxes of an open one.
- When the Mac is connected to an account: Vim keys in a chat's conversation (j, k, gg, G,
  Ctrl+d, Ctrl+u to scroll, i to type), and a Feature flags tab for the admin.

### Changed

- A pinned note or chat shown at the top of the list says where it comes from, such as
  "From Journal", instead of "Open from elsewhere".
- The values' Earlier versions lists only days whose values differ, never an empty day.

### Fixed

- Jev no longer checks a line holding no letter or digit, such as "*" or "-".

## [0.2.3] — 2026-10-24

### Added

- When the Mac is connected to an account: a Values sheet on every journal day, under
  the day's text, where you write your own values. Each version is kept by day.
- The evaluator Your values, in the Journal's Evaluators. It checks each Towards line of
  a choice point against your values and shows one compass mark: green when the line
  serves a value, red when it goes against one, grey when Jev can't tell.
- In Settings, a choice point box can be checked by a second evaluator ("Also check
  with").

### Changed

- The Evaluators pin is off at first, and the list shows when an evaluator is pinned.
- An evaluator from another book that was ticked "Show in journal" now belongs to the
  Journal, so it is listed there again.

### Fixed

- A choice point whose boxes hold only spaces or blank lines is no longer kept.

## [0.2.2] — 2026-10-24

### Changed

- Connecting to an account no longer asks you to choose: an account that already has
  notes, journal days or books shows them, and an empty account receives what the Mac
  had. Nothing is ever deleted from the account.
- Disconnecting keeps on the Mac everything it showed while connected, as its own copy.
  The Mac's earlier files are moved aside to a backup folder, not deleted.

## [0.2.1] — 2026-10-24

### Fixed

- Connecting to an account on app.unblent.com no longer fails. In 0.2.0 it failed on
  every Mac.

## [0.2.0] — 2026-10-24

### Added

- Connect the Mac to an account on app.unblent.com, from a new Account tab in Settings.
  While connected, the Mac shows that account, the same as the website and the phone,
  and syncs with it. The account needs sync turned on by the admin first. Disconnect
  stops syncing.

### Fixed

- When two devices each start the same journal day, the journal shows one day for the
  date and asks you which to keep, instead of showing two. An empty copy or a copy with
  the same text is dropped by itself.

## [0.1.2] — 2026-10-23

### Fixed

- Today's journal page no longer jumps while you type in it.

## [0.1.1] — 2026-10-23

### Changed

- A new app icon.
- The Vim keys list in Settings no longer mentions the chat box, which the Mac app
  does not have.

### Added

- Forms on GitHub for reporting a problem and for asking for something new, and
  [Discussions › Ideas](https://github.com/maciekkreft/unblent/discussions/categories/ideas)
  for voting on ideas.
- A line at the bottom of Settings: "Something not working, or an idea? Send
  feedback". The link opens the GitHub page where you choose a form to fill in.

### Fixed

- A link to a web page, in a book or in Settings, now opens in your own browser, and
  Unblent stays where you were. Before, such a link in a book did nothing.

## [0.1.0] — 2026-10-22

The first release.

### Added

- An ePub reader for DRM-free books, with a shelf of your books on the left and the
  book's contents beside it. *Meditations* by Marcus Aurelius, from Standard Ebooks, is
  on the shelf on first start.
- Highlights: mark a passage, add a comment to it, and see all of a book's highlights
  together in its Highlights note.
- Notes per book, shown beside the page you are reading. A note can also be opened in
  the middle panel.
- Links to highlights: copy a link to a passage and paste it into a note or a journal
  day. The link opens the book at that passage.
- A daily journal, one page per day. Only today's page can be edited (yesterday's stays
  open until 1 a.m.); past days are read-only.
- Vim keys, off by default: with them on, reading, moving between panels, highlighting
  and writing all work from the keyboard. "Show the keys" in Settings lists them.
- A light and a dark look that follow macOS.
- Updates from inside the app: when a new version is ready, the app asks you to
  *Restart to update* or *Later*.
- Install with Homebrew (`brew install --cask maciekkreft/unblent/unblent`) or from
  `Unblent.dmg`. Apple Silicon, macOS 12 or later.
- Everything is stored on your Mac, in `~/Library/Application Support/Unblent`. There is
  no account and no sync.

[Unreleased]: https://github.com/maciekkreft/unblent/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/maciekkreft/unblent/compare/v0.2.4...v0.3.0
[0.2.4]: https://github.com/maciekkreft/unblent/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/maciekkreft/unblent/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/maciekkreft/unblent/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/maciekkreft/unblent/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/maciekkreft/unblent/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/maciekkreft/unblent/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/maciekkreft/unblent/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/maciekkreft/unblent/releases/tag/v0.1.0
