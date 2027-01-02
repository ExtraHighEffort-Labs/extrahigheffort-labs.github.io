# ExtraHighEffort Labs website

The [Labs home page](https://extrahigheffort-labs.github.io/), [codeQomposer](codeqomposer/), [QomposerChat](qomposerchat/), [myBurnRate](myburnrate/), [DeepSeek Harness ACP](deepseek-harness-acp/), [ZCode ACP](zcode-acp/), [CostWire](costwire/), [web/stats](web-stats/), [RenderHaus](renderhaus/) and [EffortKit](effortkit/) share static HTML, CSS and a small amount of JavaScript. GitHub Pages publishes the root of `main`. There is no build step.

The home page and myBurnRate page check GitHub for the latest stable myBurnRate version. The myBurnRate page links directly to verified installer and wheel files on GitHub, including when scripts are disabled. Keep data-ws-direct in place until a separate verified download rollover. When the GitHub API confirms a stable release with the expected filenames and signatures, the links point straight to the installer and wheel. The page does not run downloads. The forecast uses sample data and runs locally.

The DeepSeek review example runs entirely in the page. The buttons simulate decisions and never start a process. The stable commands and agent setup follow v0.0.105. ACP v2 remains a protocol preview. The steering, branching and usage examples depend on client support. The setup page copies commands only on request.

## QomposerChat

The [QomposerChat 0.1.2 Windows release](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/tag/v0.1.2) is stable. Link to the named Windows ZIP, installer script and checksums on GitHub. Keep its setup prompt and build ID in sync with the tagged Windows guide. The Studio images use a disposable project with scripted inputs. QomposerChat stays separate from the six EffortKit options.

## codeQomposer

The chat walkthrough and the Side B comparison run locally with sample data. The B-Side Session video illustrates Compare using two sites made separately from the same prompt. The native video player waits for a click. Keep the transcript, caption track and artwork in sync with the edit.

In Compare, choose A or B to add a pin anywhere on a snapshot. Arrow keys move the pin, Shift takes a larger step and Enter places it. The two shortcuts add editable examples from the video. Split shows both designs. Slider remembers its position across view changes and pin edits. Review prompt opens an editable, unsent draft. The demo only references sample replies and file names. It creates no worktree and calls no agent. The challenge links to the [Compare guide](https://github.com/ExtraHighEffort-Labs/codeQomposer/blob/v0.2.3/docs/user/thread-sidebar.md#compare-models).

Test both pin orders, custom notes, pin removal, switching views, reply and file choices, prompt edits and manual copying with clipboard access blocked. With scripts disabled, check that both snapshots, the challenge brief and the download links remain available.

codeQomposer is a standalone Windows x64 beta. The Setlist ZIP contains a deliberate failing test. The 0.2.3 page links to the [tagged public beta](https://github.com/ExtraHighEffort-Labs/codeQomposer/releases/tag/v0.2.3). Back up both profile folders before upgrading. The 0.2.2 client can discover the signed offer. The move to 0.2.3 changes the handoff database and prevents in-app rollback to 0.2.2. Keep the new installer on direct GitHub delivery until a new relay route is verified. Keep pre-0.1.0 migration instructions separate. Verify the exact installer against the published checksum and the build team’s digest before changing both version labels. Retest the timer and its ZIP whenever the tester guide changes.

## Updating the site

- Keep the version labels on the project cards and product pages in sync for offline visitors. The DeepSeek label and release notes link follow the version in the install commands.
- When updating the adapter, compare both install commands with the [published quick start](https://github.com/ExtraHighEffort-Labs/deepseek-harness-acp#quick-start). Check the package name, tag and exact archive filename.
- Check Effort’s shared case, keyboard focus and reduced motion on all nine pages.
- Keep the default links usable with scripts disabled. Test direct downloads, an unavailable API and an unexpected asset name.
- Check the narrow layout, keyboard navigation and the forecast at both ends of the slider.
- Use only synthetic data in product images. The myBurnRate mark, social preview and mini monitor come from its [documentation assets](https://github.com/ExtraHighEffort-Labs/myBurnRate/tree/prod/docs/images). `native-desktop.png` is made for this site: `products.css` crops two 880 × 1280 windows at (40, 40) and (960, 40).
- Use the Labs myBurnRate release URLs. Check the static version, both signature files and the fallback paths. Keep the backup, hub-first and older Windows update instructions in the setup guide. The verified baseline is [myBurnRate 0.7.1](https://github.com/ExtraHighEffort-Labs/myBurnRate/releases/tag/v0.7.1).

Website code is licensed under [Apache 2.0](LICENSE). See [notices](NOTICE) and the [Inter license](OFL.txt).

## ZCode ACP

ZCode ACP uses the shared case, fonts and coin motion. The homepage and product page share `zcode-acp/release.js`. It validates a GitHub stable tag, repository, filenames, upload status, sizes and SHA-256 metadata before assigning any direct download. Keep the last verified version in the static markup and link to Releases first. Update the exact compatibility language, illustrated setup screen and commands after testing a new version. The budget example uses an in-memory counter only. Test both T3 configurations. With the Desktop runtime, Setup supplies only the executable. With a separate Node.js runtime it also supplies one launcher argument. The manual ZIP still requires Node.js 24+ x64. Check that the EffortKit guide and setup prompt include the ZCode instructions only when selected.

Verify the nine-page layout at phone, tablet and wide desktop widths. Test Tab focus, pointer motion, reduced motion and unavailable or malformed release data. Confirm the manual archive and installer each have their own checksum. This project distributes compiled builds separately from its development repository.

## CostWire and EffortKit

CostWire links to GitHub releases only. CostWire 0.1.12 follows 0.1.110. Pin its exact tag for setup and delivery. Test the price preview, Clayframe alert and two-day comparison against the fixed sample clock. Run the browser comparison in the tagged `scripts/check-demo-site.mjs` when refreshing the demo. Keep the database backup warning in setup prompts that include CostWire. Refresh the synthetic demo from the matching public tag with the demo-site script in the CostWire repository. Check the output in an empty folder before replacing the demo. Keep personal data and the private dashboard out of the site. EffortKit links to each project’s setup instructions. Its selection stays in the current page and never starts a download.

The primary setup action copies a plain-text request for a coding agent. The home prompt asks which tools to install. Each project limits it to its own repository. On EffortKit, check that the prompt follows the selected tools, clears on deselection and supports manual copying when clipboard access is blocked. With scripts disabled the installation links remain available.

## web/stats

The web/stats demo uses three fictional days. The two dashboard images are synthetic examples from the tagged source. Keep the installation URL, the release key fingerprint, the setup prompt and the five-tool picker aligned with the signed artifacts. Check the GitHub links from a signed-out session before deploying this page. Keep the private dashboard and its credentials out of the site. The public journey script uses only approved labels and file names.

## Measuring downloads

The optional web/stats script counts page views, demo interactions, successful setup copies and release clicks on the Labs website. A per-tab code expires after 30 minutes. GPC, DNT and disabled JavaScript keep ordinary GitHub navigation. The tracker reads no prompt or clipboard text. [What is measured](/web-stats/index.html#visitor-privacy).

The download service accepts a versioned allowlist of release files. Check file names, signatures and GitHub digests on each release. Stage and verify the new files before changing the public script. The dynamically selected myBurnRate and ZCode assets continue to use GitHub directly if a newer stable tag is outside the approved set. The Windows codeQomposer beta is pinned separately from its permanent update feed. Restore direct links before withdrawing a route.

## RenderHaus

Link to the [v1.2.0a public beta](https://github.com/ExtraHighEffort-Labs/RenderHaus/releases/tag/v1.2.0a) and its named source ZIP and SHA-256 file directly. Keep the product page, project card, EffortKit guide and agent prompt pinned together. Check the setup prompt with RenderHaus alone and alongside stable tools.

The two silent Side B samples were rendered from a new fictional project with the public beta's motion layers. Both have 288 frames at 60 fps. Keep the posters, accessible text description and playback controls. Avoid preloading the videos. The product page makes no analytics calls.
