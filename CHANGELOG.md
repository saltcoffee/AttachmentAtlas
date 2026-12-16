# Changelog

Notable user-facing changes are recorded here. Version entries are used as release notes when their matching Git tags are published.

## [Unreleased]

## [1.2.1] - 2026-12-16

### Changed

- Read independent files concurrently in bounded batches during duplicate merges. Reuse parsed references after checking each source against its expected text on every pass. Writes and removals remain sequential.
- Clarify that image cleanup scope limits recycling while scans and reference checks cover the whole vault.
- Show the affected path, byte count and applicable per-file or vault-wide limit when reference checks exceed the scan budget.

## [1.1.1] - 2026-11-26

### Changed

- Reuse UTF-8 encoded source bytes across budget validation and SHA-256 digesting during scans.
- Optimize unreferenced image selection updates to avoid repeated full-media lookups per selected path.
- Update performance benchmark assertions to the `coverageIssues` contract and record canonical snapshot manifests for scan diff verification.

### Fixed

- Normalize thrown Bases context errors to `Error` instances while preserving `SourceStateError` codes and details.
- Use Obsidian `createSpan` helpers across result and organizer UI views and enforce `@typescript-eslint/only-throw-error` and `obsidianmd/prefer-create-el` in ESLint.

## [0.1.9] - 2026-11-18

### Added

- Scan a restricted, verified subset of `.base` files instead of blocking cleanup for any `.base` presence: static table views and fixed `image("path")` formulas in a single YAML document.
- Protect images referenced by a fixed `.base` formula as read-only targets. Retain them while clearing or merging unrelated copies, without rewriting `.base` files.
- Show structured reference-coverage problems with the source, reason, impact, and an actionable next step, and explain when rescanning cannot fix an unsupported format.
- Detect executable `base` code blocks in Markdown and Canvas sources and keep them as unsupported execution sources.

### Changed

- Replace the flat blocking list with typed coverage issues across scanning, planning, the preview worker protocol (version 3), execution checks, and the review UI.
- Re-read every `.base` source at each deletion boundary, and watch participating image changes so a changed base or image stops further actions before a host deletion.
- Keep every reference check and image check consistent from list selection through confirmation and execution.

### Fixed

- Keep cleanup available for libraries whose `.base` files use only the supported static subset while unknown keys, dynamic expressions, damaged YAML, aliases, anchors, tags, merge keys, and multi-document sources still block the whole vault.
- Require an explicit save-and-close of an open Bases view before the source is treated as verified.

## [0.1.8] - 2026-11-06

### Changed

- Recycle selected unreferenced images through a simple confirmation dialog, without a separate preview or an extra consent checkbox.
- Reuse scan results without fingerprinting all images again. Check reference documents once per recycling operation instead of rereading them before every image deletion.
- Index protective reference hints once per scan to reduce large-vault scanning time while preserving filename, path, Unicode, and encoded substring protection; use the original matcher when the index exceeds its resource limits.
- Show progress while preparing reference protection. Record index use and fallback reasons in performance reports.

### Fixed

- Stop remaining deletions when reference sources, unsaved editor contents, or the active file inventory change during recycling, while retaining per-image consistency checks.
- Remove generated performance fixtures after success, failure, timeout, or interruption instead of retaining large temporary vaults.

## [0.1.7] - 2026-11-02

### Added

- Merge explicitly selected copies from multiple duplicate groups with one preview and confirmation. Show global count, byte budgets, and hidden selections, with a shortcut to review selected groups.
- Preview each group's retained target and copy mappings, and show shared reference documents once with all planned changes.
- Display the latest session's verified document and image results, including completed, partially completed, unprocessed, and unconfirmed groups. Rescan to review remaining work after a stop.

### Changed

- Use one multi-group plan and execution path for both single-group and batch merges. Write each affected document once before deleting any selected image.
- Index reference targets and incoming references while retaining actual source reads and retained-image checks at every execution boundary.

### Fixed

- Preserve real IO and verification failures when cancellation is requested during a file action, without counting unconfirmed changes as completed.
- Validate preview plans against the selected groups and source patches, and reject conflicting or altered plans before writing.
- Migrate disk benchmarks to the current plan and result contracts; reject failed or cancelled rounds and preserve historical reports.

## [0.1.6] - 2026-10-29

### Added

- Combine path, detected format, size, reference, and restriction filters with stable sorting and paginated image groups, members, and references.
- Choose retained images and individual copies explicitly. Share selections across organizer views, keep hidden selections visible through summaries, and show exact count and byte limits before cleanup.
- Build cancellable previews in a background Worker, with changed reference targets, local source context, and paginated access to complete source text.

### Changed

- Recheck source inventories, expected document contents, reference targets, and retained images before each document write and image deletion.

### Fixed

- Preserve image rows, expanded reference details, keyboard focus, and scroll position when selections change.
- Reject expired preview confirmations and discard outdated background results after selection, scan, vault, or view changes.
- Keep invalid size filters inline, report inconsistent group selections clearly, and use safe byte totals in cleanup previews.

## [0.1.4] - 2026-10-25

### Changed

- Lowers the minimum Obsidian desktop version to 1.8.7. The settings page shares its controls and save validation across the older renderer and native declarative settings on 1.13.0+, preserving settings search on newer versions.
- Checks plugin source against the pinned minimum Obsidian API as part of CI, alongside the current API types.

## [0.1.3] - 2026-10-23

### Fixed

- Uses `FileManager.trashFile()` without disabling the required review rule. Image deletion now follows Obsidian's deleted-file setting, including permanent deletion when selected. Confirmation dialogs and documentation explain that permanently deleted images cannot be restored from trash.

## [0.1.2] - 2026-10-23

### Changed

- Image cleanup sends images to system trash without creating plugin backups. Obsidian falls back to the vault's `.trash/` folder if system trash is unavailable. Restore images from the trash; rewritten references are not automatically restored.
- Removes plugin-managed recovery storage, operation history, restore dialogs, and recovery-data cleanup. Existing recovery folders are left untouched.
- Keeps previews, reference verification, and per-image checks. Interrupted operations retain applied changes and stop remaining deletions; scan again to continue.
- Simplifies the English and Chinese READMEs around installation, core workflows, and recycling behavior.

### Fixed

- Recycling always uses trash even when Obsidian's deleted-file setting is permanent deletion. A failed trash operation stops cleanup without permanently deleting the image.

## [0.1.1]

### Changed

- Requires Obsidian desktop 1.13.0 or later. Settings use the declarative API for native headings and settings search, while retaining explicit saving and path validation.
- Image recycling follows Obsidian's deletion preference through `FileManager.trashFile()` after verifying the plugin recovery copy. Trash copies are managed separately by Obsidian or the operating system.
- GitHub Releases contain only `main.js`, `manifest.json`, and `styles.css`, with build provenance attestations for all three. Manual installation ZIPs remain available through local packaging.

### Fixed

- Uses window timers for UI and hashing timeouts, and the Worker scope for fingerprint messages.
- Removes redundant type assertions and deprecated Zod finite-number checks; non-finite recovery timestamps remain invalid.
- Adds lint checks for the automated review's source rules and documents the purpose of filesystem checks, vault enumeration, and clipboard writes.

## [0.1.0]

### Added

- Automatic interface language selection from Obsidian settings: Simplified Chinese for Chinese locales and English for all other languages, including commands, settings, progress, recovery dialogs, and plugin diagnostics.
- 0.1.0 desktop development build with image inventory, size/dimension display, and SHA-256 duplicate groups.
- Exact-duplicate reference rewriting, unreferenced-image recycling without a waiting period, and explicit previews with execution-time rechecks.
- Read-only reference indexing for compressed/uncompressed Excalidraw Markdown drawings and standalone scenes; drawing-used images are protected individually and recommended as retained copies.
- Visible reasons for disabled cleanup actions, a shortcut to blocking issues, and a “Potentially unreferenced” category when reference coverage is incomplete.
- Checksummed recovery records, compensation, conflict-safe restore, and local operation history.
- Historical behavior, removed in 0.1.2: a single `.attachment-atlas-recovery/` area for recycled images, note snapshots, and journals; no use of Obsidian trash. Successful verified restoration removes the operation's recovery data automatically.
- Recovery storage totals, per-record and selected-record cleanup, an empty-area preview, explicit permanent-deletion consent, and resumable interrupted cleanup. Unfinished or damaged records are protected.
- Native organizer view, protected paths, whole-vault reference coverage, and inline fingerprint Worker.
- TypeScript, lint, fault-injection tests, production bundling, third-party notices, local install packaging, and CI.
- Synthetic test vault generator and manual acceptance guide.
- Automated tag releases with standard plugin assets, an installation ZIP, and version-specific changelog notes.

- Attachment Atlas branding, the `attachment-atlas` plugin ID, and bilingual README.
- MIT license, contribution and security guidance, issue/PR templates, and documentation CI.

### Fixed

- Removed the unnecessary category-bar hover tooltip in the organizer.
- External application links such as `weread://bestbookmark` no longer block vault reference checks.
- Unrelated images remain eligible when supported Excalidraw drawings are present; damaged or unsupported drawing data still requires review.
- Images nested inside Markdown links are included in reference analysis and duplicate-merge updates, including Canvas text nodes.
- Markdown destinations with named or numeric character references resolve correctly; merging preserves query strings and fragments.
- A failed initial recovery-plan write removes its newly created empty operation directory so the operation can be retried. Partial or unknown recovery material remains protected.
- The current-attachment-folder command follows Obsidian attachment preferences and handles vault-root scopes correctly.
