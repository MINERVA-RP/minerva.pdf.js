# The `minerva` branch

This branch is [mozilla/pdf.js](https://github.com/mozilla/pdf.js) plus the changes Minerva needs to embed pdf.js's viewer components (`PDFViewer`, `PDFPageView`, the text and annotation layers) in a desktop and mobile app. The app runs in WebKit (WKWebView on macOS and iOS, WebKitGTK on Linux), WebView2 on Windows and Android System WebView, so many of the changes fix pdf.js on those engines. The others add options and hooks for an embedder. Upstream's own viewer (`gulp server`) keeps working.

`master` mirrors upstream. The changes live on `minerva`.

## Upstream base

[`minerva-upstream.json`](minerva-upstream.json) records the upstream release this branch was last merged with: its `ref`, `commit` and `version`. The `minerva` build is numbered with that `version`.

## What's changed

Every change carries a `[minerva]` comment saying why, and each commit message describes what it changes.

```bash
base=$(node -p 'require("./minerva-upstream.json").commit')
git diff --stat "$base" -- . ':!MINERVA.md' ':!minerva-upstream.json'   # the whole patch
git log --no-merges "$base"..minerva                                    # change by change
git grep -n '\[minerva\]'                                                # every marked hunk
```

## Building

```bash
npm ci
PDFJS_VERSION=5.7.284 npx gulp minerva   # the version from minerva-upstream.json
```

The `minerva` task writes a `pdfjs-dist`-shaped package to `build/minerva/`. It has the same bundles, CSS, type declarations and assets as `gulp dist`, with these differences:

- No legacy builds, no minified main bundle and no scripting sandbox.
- An extra `web/pdf_viewer_embed.css`: `pdf_viewer.css` without the stock viewer's UI and the annotation editor (the "Ignored in MINERVA_EMBED" regions), about 25 KB instead of 265 KB.
- `web/pdf_viewer.mjs` imports `../build/pdf.mjs` instead of reading `globalThis.pdfjsLib`, so importing the viewer before the core works.

Without `PDFJS_VERSION`, `createBuildNumber()` counts commits as upstream does, which needs the full history.

## Making a change

- Keep changes small and additive: a new option, a changed default, a hook. Every upstream merge has to carry them, and a small patch merges cleanly.
- Mark each change with a `[minerva]` comment saying why. Mark lines in upstream's import lists too, so a conflicted merge can be redone by hand.
- Follow upstream's style: `npx eslint <files>` and `npx prettier --check <files>`. Add specs next to upstream's and run `npx gulp unittestcli` for changes to `src/` and `web/`.
- Write comments and commit messages for someone who knows pdf.js but not the app.

## Merging upstream

Merge, never rebase, and never force-push `minerva`. The app records commits of this branch, so they must stay reachable.

```bash
git fetch --no-tags https://github.com/mozilla/pdf.js.git tag v6.5.438
git merge --no-ff --no-commit v6.5.438
# set ref, commit and version in minerva-upstream.json, resolve conflicts, then:
git add -A && git commit
```

Then build, run `npx gulp unittestcli`, and check that every `[minerva]` hunk survived. Minerva's `npm run pdfjs:update -- <ref>` runs these steps.
