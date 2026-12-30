# FormScript

A parametric CAD studio in the browser. Describe a part in plain English, adjust its dimensions with
sliders, and download an STL for 3D printing.

## 1. Product concept and motivation

Text-to-CAD tools tend to fail in two ways. The model produces code that does not compile, or each
small change ("make it 5 mm wider") goes back through the model, which may alter things you did not
ask for.

FormScript narrows both:

- **The AI writes a program, not a mesh.** The output is OpenSCAD source with its dimensions
  declared as named variables with ranges.
- **Dimension changes are deterministic.** A slider rewrites one number in the source and recompiles
  locally. No model call, no cost, nothing else changes.
- **The compiler is the check.** Every generated model is compiled in your browser with OpenSCAD
  WebAssembly. If it fails, the compiler's `stderr` goes back to the model for a fix.

- **Pictures are the second check.** Code that compiles can still be the wrong shape, so a vision
  model looks at renders of the result next to your request and sends what it finds back for a fix.

## 2. Implemented architecture

```
prompt ──► server function (Workers) ──► OpenRouter ──► { title, summary, scadCode }
                                                              │
             ┌──────────────── stderr, up to 2 repairs ◄──────┤
             ▼                                                ▼
sliders ◄── parameter scanner ◄── scadCode ──► Web Worker (OpenSCAD WASM) ──► STL ──► Three.js
                                                              ▲                        │
                                     issues, 1 revision ──────┴── vision model ◄── 4 renders
```

### Full-stack TypeScript on the edge

[TanStack Start](https://tanstack.com/start) running on Cloudflare Workers, built with Vite and
`@cloudflare/vite-plugin` 1.x. Server functions handle generation and the model library. Data lives
in Cloudflare D1 through Drizzle ORM. Strict typing and no-floating-promises are enforced.

### Authentication and storage

[Better Auth](https://better-auth.com) with email and password, backed by D1. There are no mock users
or session bypasses. Routes under `_authed` require a session, and every server function checks it
again, scoping queries to the signed-in user. Rate limits are stored in the database.

Signed-in users can save, fork and delete models, keep each model's prompt history, and start from
templates.

### OpenSCAD in a Web Worker

[openscad.worker.ts](src/workers/openscad.worker.ts) loads `openscad.js` and `openscad.wasm` at
runtime from `public/openscad/`. They are never imported through Vite, which avoids bundler
collisions with the Emscripten output.

- Compiles use the Manifold geometry kernel (`--backend=manifold`; this build rejects the older
  `--enable=manifold` flag).
- Each compile gets a fresh instance, because `callMain` cannot safely run twice.
- A watchdog on the main thread ends a compile after 15 seconds, with a separate 60-second limit for
  downloading the roughly 10 MB binary.
- Only the newest queued request runs, so dragging a slider does not build a backlog.

### Parameters from Customizer comments

[scad-params.ts](src/lib/scad-params.ts) turns annotated assignments into sliders:

```openscad
width = 60;  // [20:150]      -> min 20, max 150, step 1
wall  = 2;   // [0.8:0.2:6]   -> min 0.8, step 0.2, max 6
```

It is a regular-expression scanner, not a full AST parser. It skips comments and strings, tracks
bracket depth so that only top-level variables count, and edits a value in place without touching any
other character.

### Self-repairing generation

[ai-cad.ts](src/server/ai-cad.ts) calls OpenRouter (`anthropic/claude-sonnet-5.5`) with a strict
JSON schema. [useAiCad.ts](src/hooks/useAiCad.ts) compiles the result and, if OpenSCAD rejects it,
sends the code and `stderr` back, at most twice. Failures that changing code cannot fix, such as the
compiler not loading, are not retried.

### Visual validation

Code that compiles can still be the wrong shape: a missing hole, three ribs instead of four, a
70 mm part that should be 50. After a model compiles, [model-views.ts](src/lib/model-views.ts)
renders it offscreen with Three.js from four sides (isometric, front, right, top), with orthographic
cameras on white and dark edge lines so proportions read true. The pictures, the measured bounding
box, the code and the prompts behind the model go to a vision model
([visual-check.ts](src/server/visual-check.ts)), which answers with a strict JSON verdict:
whether it matches, a one-line note for the user, and concrete issues.

Issues go back to the generator as a `revise` request, once, then the result is compiled (with the
usual compiler repairs) and checked again. If the revision does not compile, the checked model comes
back. The prompt bar shows the verdict: passed, fixed after the check, or the issues still seen. A
check that cannot run, such as when the budget is spent, never undoes a model that compiled.

The check is on by default and can be turned off with the "Visual check" box next to Generate. It
reports only problems it can see or measure against the request, not style choices. Each check is
one more AI request against the same budget.

Spending is capped at $20 per user in total. Each request reserves its worst-case cost in a single
SQL statement, then settles to the real cost, so parallel requests cannot pass the cap together.

### Server compiles in a container

Agents have no browser, so models also compile on the server. Each user gets one `CadKernel`
Durable Object ([cad-kernel.ts](src/server/kernel/cad-kernel.ts)) that owns a Cloudflare Container
running native OpenSCAD, build123d and JSCAD ([Dockerfile](containers/kernel/Dockerfile)). A compile takes
a set of source files and an entry file, and returns a binary STL, geometry stats (bounding box, volume,
triangle count, manifold check), errors and warnings with file and line numbers, and optional PNG
views. The contract lives in [kernel.ts](src/lib/kernel.ts), so other modeling languages can be added
behind it. A compile that meets another compile of the same model waits for it, up to a minute,
rather than failing.

The browser's WASM build is unchanged and still gives the instant preview. When a model is saved,
the Studio also compiles it on the server and shows the result next to "Saved".

| Limit                  | Value                                                 |
| ---------------------- | ----------------------------------------------------- |
| Container              | `standard-1` (1/2 vCPU, 4 GiB), no network access     |
| Sleep                  | After 2 idle minutes                                  |
| Compile timeout        | 60 seconds, renders included                          |
| Concurrent compiles    | 1 per model, 2 per user                               |
| Compile rate           | 120 per user per hour                                 |
| Monthly compute budget | $1 per user, reserved then settled like the AI budget |
| Source size            | 20 files of up to 60,000 characters                   |

Compiles run as an unprivileged user inside the container, in a fresh directory that is deleted
afterwards.

### Workspaces and versions

A model is a set of files (`model_files`) with an entry file, and every change is a numbered version
(`model_versions`) holding all the files, who made it ("Studio", or an agent such as "Claude via
MCP"), a message, and the server check of that version.

One `ModelWorkspace` Durable Object per model ([model-workspace.ts](src/server/workspace/model-workspace.ts))
is the only writer. It applies changes in order in one D1 batch, compiles each new version on the
owner's kernel, and sends every version and check over a WebSocket at
`/api/models/<id>/live` to the Studio tabs that have the model open. A tab with no unsaved changes
loads an agent's edit straight away; otherwise it offers to load it.

The Studio's History panel lists versions and restores any of them as a new version, so nothing is
lost. Titles and prompt history are not versioned.

### Measuring

[src/lib/measure](src/lib/measure/index.ts) reads dimensions off the compiled mesh, so it works the
same for every kernel. It groups triangles into flat faces, then follows faces that lie on one
circle to find holes, posts and rounded corners. The `measure` tool and the Studio's Measure button
use the same code, so an agent and a person see the same numbers.

- **Diameters** are the size the code asked for. A round hole in a mesh is really a polygon, so
  `measure` also gives the largest pin that fits.
- **Thickness** is read along a straight line through the model, as each stretch of material and gap.
- **Not found:** cones, balls, threads and slots as such. A slot shows as two arcs and two faces.
  Curves with fewer than eight sides count as flat faces.

### Agents over MCP

`/mcp` is a remote MCP server (Streamable HTTP) for Claude, ChatGPT, Gemini, Cursor and any other
MCP client. Add `https://<your FormScript host>/mcp` as a custom connector; the client discovers the
sign-in through `/.well-known/oauth-protected-resource/mcp` and opens FormScript's login and
consent pages.

Better Auth is the OAuth 2.1 authorization server (`@better-auth/mcp`): PKCE, dynamic client
registration, Client ID Metadata Documents, refresh tokens and revocation, all stored in D1.
Access tokens are JWTs for the `/mcp` audience and must carry the `models` scope, which lets the
agent read, create, edit and fork any model the user owns. Nothing is shared between users.

| Tool                 | What it does                                                                          |
| -------------------- | ------------------------------------------------------------------------------------- |
| `list_models`        | The user's models, newest first                                                       |
| `create_model`       | Creates and compiles a model from one or several files                                |
| `fork_model`         | Copies a model and all its files                                                      |
| `read_file`          | A file with line numbers, the file list and the Customizer values                     |
| `edit_file`          | Replaces text, rewrites, deletes or adds a file, or changes entry                     |
| `set_params`         | Changes Customizer values without touching other code                                 |
| `render`             | Pictures from up to four angles                                                       |
| `inspect`            | Bounding box, volume, triangle count, watertightness and parameters                   |
| `measure`            | Hole sizes, spacing, wall thickness, flat faces and separate bodies                   |
| `history`            | Versions with author, message and check result                                        |
| `diff_versions`      | Unified diff between two versions                                                     |
| `revert`             | Restores a version as a new version                                                   |
| `stress_test`        | How far a part bends, peak stress and a safety factor                                 |
| `check_printability` | Print problems and where they are: holes, bed fit, overhangs, thin walls, bed contact |
| `set_build_plan`     | Writes the build steps and shopping list, checked against the design's parts          |
| `show_build_plan`    | The steps in 3D with print files, or as text in hosts without views                   |
| `export`             | A signed 3MF, STL or STEP download link, valid for an hour                            |

Every edit makes a version labelled with the client's name ("Claude via MCP"), compiles it on the
user's kernel and returns diagnostics with line numbers, stats and a preview, so agents rarely need
a separate render. The Studio sees the edits live. Exports are kept in R2 (`EXPORTS`).

### 3MF export and print checks

3MF ([three-mf.ts](src/lib/three-mf.ts)) is the format slicers open directly; it states its units and
is several times smaller than STL. It is made from the compiled STL without a second compile: in the
browser for the Studio's "Download .3MF" button, and on the server for `export` over MCP,
`GET /api/v1/models/:ref/3mf` and `formscript export --3mf`.

[printability.ts](src/lib/printability.ts) checks a compiled mesh, as oriented, for a filament printer.
The Studio's Print check panel runs it in a Web Worker and highlights the problem on the model;
agents get the same report, with coordinates, from `check_printability`.

A model with several named parts is checked part by part, each resting on its own lowest point, and
its 3MF holds one object per part, laid out side by side for printing. The Studio does not know the
parts yet, so its panel and download treat the model as one piece.

| Check       | Flags                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| Watertight  | Holes, hairline cracks, and parts that meet only along an edge                                                      |
| Bed fit     | Models that do not fit the printer, after trying every turn on the bed and laying them on a side                    |
| Overhangs   | Areas leaning out more than 45°, except narrow lips and spans up to 10 mm held at both ends                         |
| Thin walls  | Walls under 0.8 mm and flat plates under 0.4 mm, measured by rays from about 4,000 points, so tiny ones can slip by |
| Bed contact | Parts that are tall for the area touching the bed                                                                   |

These are rules of thumb for a 0.4 mm nozzle; a slicer has the last word. Printer sizes are in
[printers.ts](src/lib/printers.ts).

Each version compiles once. The result is kept in the same bucket under `compiled/`, so inspecting,
exporting or showing an unchanged model reuses it, and pictures are rendered from the stored mesh. A
change to the kernel image makes new results. Raise `COMPILER_REVISION` in
`src/server/kernel/cache.ts` when a change to the compile code itself would change them.

Edits never silently overwrite each other. Text replacements and slider values are applied to the
newest source, and replacing or deleting a whole file names the version it was read at and is
refused if a newer one exists.

### 3D viewer in the chat (MCP App)

`show_model` carries an [MCP App](https://modelcontextprotocol.io/docs/extensions/apps): hosts
such as Claude, ChatGPT and VS Code render `ui://formscript/viewer.html` inline, with the Studio's
Three.js viewport and sliders. `stress_test` opens the same view with the tested part coloured by
stress. Moving a slider calls `preview_params` (visible to the view only),
which compiles the values without saving and returns a signed mesh link; the view tells the agent
what the user is trying through `updateModelContext`, and the owner can save the values as a new
version. Its CSP allows network requests to this server only.

The view lives in [src/mcp-app](src/mcp-app) and is built into one inline HTML file, embedded in the
Worker as `src/server/mcp/viewer.gen.ts`. Run `pnpm build:viewer` after changing it or the
components it uses.

The viewer follows the hosts' design rules. Inline it is a card that sizes to its content with two
actions, "Open in FormScript" and "Adjust" (or "Expand" for a model without sliders), and no
scrolling of its own; the sliders, the Grid, Wireframe and Download tools and "Save as new version"
live in fullscreen, inside the host's safe-area insets. Hosts without fullscreen get the sliders in
the card. It takes the host's light or dark theme, colours and fonts from the host context
(`applyHostStyleVariables`), falling back to FormScript's own light and dark palettes, shows a
skeleton until the model arrives, and uses 44px tap targets on touch screens. On phones the 3D view
ignores touches until tapped ("Tap to turn"), so the chat still scrolls past it. In ChatGPT,
unsaved slider values are kept with `window.openai.setWidgetState`. The Studio's viewport is
unchanged.

#### Parts, explode and section

A design with several named parts can be taken apart in the viewer, the workspace and, for build123d
models, the Studio. **Parts** lists each part with its colour and size, hides or isolates it, and has
the Explode slider. **Section** cuts any model along X, Y or Z.

- **One mesh.** Each part draws its run of triangles from the one STL
  ([viewport-parts.ts](src/lib/viewport-parts.ts)), so triangle numbers mean the same everywhere.
- **Explode.** Parts back out the opposite way to their `direction` in `build.steps` of
  `formscript.json`. Without one, parts inside the biggest part go up and others go outwards
  ([take-apart.ts](src/lib/take-apart.ts)). Measuring puts the design back together first.
- **Section.** Clipping planes make the cut and the stencil buffer fills it, part by part.
- **The chat.** Clicking a part tells the agent its name, size and place through
  `updateModelContext`. A marked spot names its part too, measured in the assembled design.
- **Colours** come from `parts` in `formscript.json`, or from a fixed palette.

#### Try it: simulated physics

**Try it** in the viewer stands the design on a table, where people can drop it, push it, drag its
parts and add balls. Parts move as the `joints` of `formscript.json` say.

- **Engine.** [Jolt Physics](https://github.com/jrouwe/JoltPhysics.js) (MIT), in its plain JavaScript
  build, because the default content policy of MCP Apps does not allow WebAssembly.
  `scripts/jolt-plugin.ts` serves it from the `jolt-physics` package at `/jolt/`, and the view imports
  it only when Try it opens. When you update the package, update `JOLT_VERSION` in
  `src/lib/physics/jolt.ts` too.
- **Shapes.** Engines cannot collide two moving meshes. Nearly convex parts and wheels use their
  convex hull, and the rest use at most 64 blocks that keep their hollows (`voxels.ts`). Weight and
  balance come from the real mesh.
- **Joints.** Parts joined to each other pass through each other, so a joint without limits can swing
  a part into its neighbour.

### Workspace app in the chat

`open_workspace` opens the whole workspace as an MCP App (`ui://formscript/workspace.html`, the same
page as the viewer): the user's library, and for each model its 3D view, sliders, code, versions and
sharing, with New model and Fork. Inline it is a short card that leads into fullscreen; Claude opens
it beside the chat (`preferredDisplayMode: "fullscreen"`). The tool carries a global entry point
(`_meta["openai/ui"].entrypoints`), so Claude can list FormScript on its Artifacts page for people
to open and pin without asking, once the connector is Verified or added as a custom connector. All
inputs are optional so it opens with `{}`.

The view does its work with the server's own tools (`edit_file`, `set_params`, `revert`,
`share_model`, `fork_model`, `create_model`) plus two that only views can call, `workspace_library`
and `workspace_model`. Calls from the view do not prompt the user. When a model is open the view
tells the agent which one through `updateModelContext`. Downloads go through the host's
`downloadFile`, since the sandbox blocks download links.

While the workspace is open it works with the agent live. It offers app tools, registered in the view
with `onlisttools`/`oncalltool`: `get_workspace_view`, `open_model_in_workspace`,
`show_workspace_panel` and `try_slider_values` (previews without saving; the user saves). Their
definitions never change, so an "Always allow" the user saves keeps holding. The view also follows
versions saved elsewhere, by the agent, the Studio or the CLI: it checks `workspace_head` every 4
seconds while visible (every 15 after two quiet minutes) and reloads, or, when the user has unsaved
slider values or code, offers "Load it" instead of replacing their work. Polling goes through the
host's tool calls because the sandboxed view has no session cookie for the Studio's WebSocket.

#### The Studio inside the workspace

For their own models the workspace has a **Studio** button that frames the real Studio, with the AI
prompt bar and spot marking, inside the chat app. The workspace resource declares this site in
`_meta.ui.csp.frameDomains` and sets `_meta.ui.domain` to Claude's sandbox host for this server (the
first 32 hex characters of the SHA-256 of the MCP URL, under `claudemcpcontent.com`). Every HTML page
answers with `Content-Security-Policy: frame-ancestors 'self' https://claude.ai https://<that host>`
(plus local origins on a local server), so nobody else can frame the site.

Sign-in: the view calls `studio_sign_in`, a view-only tool that stores the hash of a random token for
60 seconds. It frames `/embed/studio?model=…`, which announces itself, receives the token by
`postMessage` from a trusted parent origin, and trades it once at `POST /api/auth/embed/sign-in` for
a 12-hour session cookie marked `SameSite=None; Secure; Partitioned`. That cookie exists only inside
the chat app's frame, never on the site itself. Framed, the Studio hides Settings and Sign Out.

Where it works: Claude loads an embedded site only for a Verified directory listing that allows its
origin, or for custom connectors in some organizations after the user allows it. Where the host
reports that it blocked the origin, the button opens the Studio in a browser instead, and the framed
Studio always has "Open in a browser". `ui.domain` uses Claude's format; ChatGPT defines its own, so
ChatGPT may need its own value once its rules for framing sites are settled.

### CLI, API keys and connected agents

Coding agents work best with files, so `/api/v1` is a small HTTP API over the same workspace and
[`cli/`](cli/README.md) is a dependency-free `formscript` command (`pull`, `push`, `watch`,
`render`, `export`, `create`, `fork`). Requests use API keys from Better Auth's api-key plugin:
made under Settings, shown once, stored hashed, prefixed `fs_` and limited to 300 requests a
minute. Each write is credited to the key, such as "CLI key: laptop". A push names the version it
was based on, so it never overwrites an agent's newer edit.

Settings lists every connected agent, OAuth apps and API keys, with when it was last used.
Disconnecting an app deletes its consent and tokens, and `/mcp` checks the consent on every call,
so the app stops at once rather than when its access token expires.

### Second kernel: build123d and STEP

A model is either OpenSCAD (`.scad`, the default) or [build123d](https://build123d.readthedocs.io)
(Python, `.py`), set when it is created. build123d is an OpenCascade B-rep kernel, so it handles
fillets, chamfers and lofts that OpenSCAD makes hard, and it exports STEP files that other CAD tools
open as solids. It lives in the same container: Python 3.13 and a pinned build123d in their own
virtual environment, run by [run_build123d.py](containers/kernel/run_build123d.py), which reports
Python errors with file and line like OpenSCAD's.

```python
from build123d import *

width = 40  # [10:1:100]

with BuildPart() as part:
    Box(width, 30, 10)
    fillet(part.edges().group_by(Axis.Z)[-1], radius=2)

show(part)  # or assign the final shape to `result`
```

Customizer sliders work the same way, from top-level assignments with a range comment. Python cannot
run in the browser here, so the Studio and share page compile build123d models on the server: slider
changes take a few seconds and count against the viewer's compile limits, so signed-out visitors see
the gallery picture instead. The Studio's AI prompt writes OpenSCAD and is hidden for build123d
models, which are edited by agents or the CLI; the dashboard has a "New build123d model" starter.

STEP export: the Studio's "Download .STEP" button, `export` with `format: "step"` over MCP,
`GET /api/v1/models/:ref/step`, or `formscript export --step` (also chosen by `-o part.step`).
Agents create one with `create_model` and `language: "build123d"`; the CLI picks build123d when a
folder has `.py` files and no `.scad` files.

Building the image behind a proxy that intercepts TLS needs its CA for pip, passed as a build secret
that is not kept in the image:
`docker build --secret id=pip-ca,src=/path/to/ca.pem containers/kernel`.

### Third kernel: JSCAD

A model can also be [JSCAD](https://openjscad.xyz) (JavaScript, `.js`), set when it is created. JSCAD
is a CSG library like OpenSCAD's, written in plain JavaScript, so a JSCAD model compiles in the
browser as instantly as an OpenSCAD one, and on the server for agents and saved-version checks.
Both sides use the same pinned `@jscad/modeling` (2.13.0). A model is a CommonJS module whose `main`
returns a solid or an array of solids:

```js
const { primitives } = require("@jscad/modeling");

const width = 40; // [10:1:100]

const main = () => primitives.roundedCuboid({ size: [width, 30, 10], roundRadius: 2 });

module.exports = { main };
```

Sliders come from top-level `const`, `let` or `var` assignments with a range comment, as in the other
kernels. A JSCAD `getParameterDefinitions` is honoured too: `main` receives its initial values.
`console.log` output comes back as echoes.

- **Browser**: [jscad.worker.ts](src/workers/jscad.worker.ts) runs the model through
  [jscad.ts](src/lib/jscad.ts) and meshes it to STL, under the same watchdog and newest-request-only
  queue as the OpenSCAD worker. Since a shared model's code is someone else's, the worker removes
  `fetch`, `XMLHttpRequest`, WebSockets, storage and nested workers before running it, and
  [public/\_headers](public/_headers) serves it with `default-src 'none'; script-src 'unsafe-eval'`,
  which also blocks `import()`. The preview runs the entry file only; requiring the model's other
  files works on the server.
- **Server**: [run_jscad.cjs](containers/kernel/run_jscad.cjs) runs in the kernel container under
  Node's permission model, reading only the library and its own job folder, writing only there, and
  without child processes. Models may require `@jscad/modeling` and their own files, nothing else.
  It writes the same `result.json` as the build123d runner.

JSCAD's booleans can leave tiny gaps where curved faces meet, so the server's manifold check may
report a curved JSCAD model as not watertight; slicers repair these. STL export works as for
OpenSCAD; there is no STEP. The Studio's AI prompt still writes OpenSCAD, so JSCAD models, like
build123d ones, are edited by agents or the CLI, which picks JSCAD for a folder of `.js` files with
no `.scad` or `.py` files. The dashboard has a "New JSCAD model" starter.

### Build steps

`set_build_plan` stores steps and a shopping list in the `build` section of `formscript.json`, and
refuses a step that names a part the compiled model does not have. It also stores a hash of the
geometry files ([geometry-hash.ts](src/server/geometry-hash.ts)). When the hash no longer matches,
the Build it view and `show_build_plan` say the steps may be out of date. Any edit to a geometry
file changes the hash, even one that leaves the shape alone.

[BuildIt.tsx](src/mcp-app/BuildIt.tsx) shows each step's parts highlighted, with earlier parts in
place and later ones hidden, and cuts each part's 3MF and STL out of the model's mesh in the browser.

### Stress tests

`stress_test` holds a part in one place, pushes on it in another and estimates how far it bends,
where stress peaks and how close it is to breaking.
[run_stress.py](containers/kernel/run_stress.py) runs in the kernel container on the part's mesh, so
it works for all three kernels, and counts against the same budget and time limit as a compile. It
fills the part with up to about 100,000 small bricks, solves them as a linear elastic solid with SciPy, and
reads stress on the part's real surface.

- It solves twice, the second time with bigger bricks. If peak stress is still rising, as at a sharp
  inside corner, the result says so.
- Walls thinner than one and a half bricks are refused with the thickness needed, not solved.
- Material values and their data sheets are in [materials.ts](src/lib/materials.ts). Printed plastics
  are weaker across their layers, so the layer direction matters.
- Joints, impacts, tipping, infill and the part's own weight are left out, and every result says so.

Its answers are checked against hand calculations in
[test_stress.py](containers/kernel/test_stress.py), which needs only NumPy, SciPy and Pillow:
`python containers/kernel/test_stress.py`.

### On phones

The site fits a phone: the signed-in header folds Settings, high contrast and sign out into a Menu,
and the Studio puts the model first, its sliders under it and the AI prompt at the bottom, in thumb
reach and above the home indicator. The site can be added to the home screen (web app manifest and
icons in `public/`). Desktop layouts are unchanged.

### Ready for app directories

The Claude Connectors Directory and the ChatGPT app directory both list remote MCP servers like
this one. What they check for is in place:

- Every tool has a title and all four hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`,
  `openWorldHint`), set in [annotations.ts](src/server/mcp/annotations.ts). No tool is
  destructive, because edits add versions that `revert` can undo; `share_model` is open-world
  because it can publish a model.
- Public pages: [/docs](src/routes/docs.tsx) (setup, example prompts, tools, limits) and
  [/privacy](src/routes/privacy.tsx). The consent page links the privacy policy.
- Users can delete their account in Settings, which removes every model, version, key and
  connection (D1 cascades, and gallery pictures are removed from R2).
- The MCP server reports its website and icon, and the site has an icon set and a web app manifest
  in `public/`.
- `SUPPORT_EMAIL` (required, like the other secrets) is the contact shown on both pages.

Submitting itself needs the owner's accounts: a reviewer test account with sample models, an
OpenAI-verified organization for ChatGPT, and 3 to 5 screenshots of the 3D viewer for Claude's MCP
App carousel.

### Sharing and forking

Each model is private (owner and the owner's agents), unlisted (anyone with its link) or public
(also listed in the gallery). The Studio's Share panel sets it; the first share makes a random link
`/m/<slug>` that opens a read-only page with the 3D view, sliders that change only the local
preview, and a Fork button. Viewers never see the owner's prompts.

Every model carries an open license, shown on its shared page. The default is
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/): a public domain dedication, so anyone
may print, sell or remix a design with no strings attached. Owners can pick CC BY 4.0 or CC BY-SA 4.0
in the Share panel instead, and a fork keeps its original's license.

Anyone signed in can fork a model they can see. The copy is private, keeps all its files and links
back to the original, which counts its forks. `/gallery` lists public models with search. A public
model's thumbnail is the iso view of its newest version, rendered by the same server compile and
kept in R2 (`thumbnails/<id>.png`, served at `/api/thumbnails/<slug>`).

Agents get the same rules: `share_model` sets visibility (owner only), `search_gallery` finds
public models, and `read_file`, `render`, `inspect`, `export` and `fork_model` accept a share link
for someone else's model. Editing tools work only on the user's own models.

### OpenSCAD libraries

OpenSCAD models can use [BOSL2](https://github.com/BelfrySCAD/BOSL2) (BSD 2-Clause) for proven
threads, gears, screws and rounded shapes, starting with `include <BOSL2/std.scad>`. One pinned copy
lives in `containers/kernel/libraries/BOSL2`, and both compilers use it:

- **Browser.** A Vite plugin (`scripts/openscad-libraries-plugin.ts`) serves the folder as
  `/openscad/libraries/BOSL2.json`. The WASM worker fetches it only when a model includes BOSL2,
  keeps it in memory, and writes it into OpenSCAD's in-memory filesystem before each compile.
- **Kernel container.** The Dockerfile copies the folder into OpenSCAD's built-in library path.

The AI system prompt allows BOSL2 and no other library. To move to a newer release, run
`pnpm vendor:bosl2 <tag>`, such as `v2.0.793`, and rebuild the kernel image.

### Interface

A blueprint-and-chalk design system with a high-contrast mode. See
[docs/design-system.md](docs/design-system.md). The public landing page includes a live demo that
needs no account.

## 3. Roadmap and architectural extensions for the Casper Studios team

Both items first listed here, visual validation and BOSL2, are now built and described in section 2.

## 4. Local setup guide

Requirements: Node 22.12 or later and pnpm 12.

```bash
pnpm install
```

```bash
cp .dev.vars.example .dev.vars
```

Fill in `.dev.vars`:

| Variable             | Value                                             |
| -------------------- | ------------------------------------------------- |
| `BETTER_AUTH_SECRET` | Output of `openssl rand -base64 32`               |
| `BETTER_AUTH_URL`    | `http://localhost:5173`                           |
| `OPENROUTER_API_KEY` | A key from [openrouter.ai](https://openrouter.ai) |
| `SUPPORT_EMAIL`      | Contact address shown on /privacy and /docs       |

Without a valid OpenRouter key, everything except AI generation still works.

Create the local database:

```bash
pnpm db:migrate:local
```

Local development builds and runs the kernel container (OpenSCAD, build123d and JSCAD), so Docker must be running. If you
do not need server compiles, set `"dev": { "enable_containers": false }` in `wrangler.jsonc`; saving
then reports the server check as skipped.

Start the app at <http://localhost:5173>:

```bash
pnpm dev
```

Optionally, with the app running, create a local test account (details are written to the gitignored
`.seed-account.json`):

```bash
pnpm db:seed
```

### Other commands

| Command                                | Does                                  |
| -------------------------------------- | ------------------------------------- |
| `pnpm check`                           | Format, lint and type-check           |
| `pnpm build`                           | Production build                      |
| `pnpm db:generate --name <short_name>` | New migration from the Drizzle schema |
| `pnpm db:migrate:remote`               | Migrate the submitted site's database |
| `pnpm run deploy`                      | Build and deploy the submitted site   |
| `pnpm deploy:beta`                     | Build, migrate and deploy the beta    |

Use `pnpm run deploy`, not `pnpm deploy`, which is a different built-in pnpm command. It and
`pnpm db:migrate:remote` change the submitted site and its database, so they stop unless
`FORMSCRIPT_DEPLOY_SUBMITTED=yes` is set for that command. Use `pnpm deploy:beta` for everything else.

To deploy your own copy, create a D1 database, put its id in `wrangler.jsonc`, create the R2
bucket with `wrangler r2 bucket create formscript-exports`, clear out old compiles with
`wrangler r2 bucket lifecycle add formscript-exports old-compiles compiled/ --expire-days 30`
(they are made again when needed), set the three
variables with `wrangler secret put` (using your deployed URL), run the remote migrations, then
deploy. Server compiles need the Workers Paid plan, which includes Containers, and Docker on the
machine that deploys, to build the image.

### Hosted beta

The beta is a separate Worker, `formscript-beta`, for trying current code from real AI apps. It
has its own D1 database (`formscript-beta`), R2 bucket (`formscript-beta-exports`), Durable Objects,
containers and secrets, set under `env.beta` in `wrangler.jsonc`, and shares nothing with the submitted
site except the Cloudflare account. Accounts and models from one do not exist on the other.

To set it up once, with Docker running and Wrangler signed in:

1. Create the database and bucket with `pnpm beta:create`. It also expires cached compiles
   (`compiled/` in the bucket) after 30 days.
2. Copy `.dev.vars.example` to `.dev.vars.beta` (gitignored) and fill it in, with a new
   `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL=https://formscript-beta.<your subdomain>.workers.dev`.
   Anyone can sign up, so use an OpenRouter key with its own credit limit.
3. Deploy with `pnpm deploy:beta --secrets-file .dev.vars.beta`.

The [Deploy beta workflow](.github/workflows/deploy-beta.yml) does all of this on GitHub instead,
on every merge into `main`, once the repository secret `CLOUDFLARE_API_TOKEN` holds a Cloudflare
account token that can edit Workers Scripts, D1, Workers R2 Storage and Containers.

By hand, `pnpm deploy:beta` builds, applies new migrations and deploys. Connect an AI app to
`https://formscript-beta.<your subdomain>.workers.dev/mcp`.

The bundled OpenSCAD build is GPL-licensed software. Check the licence terms before distributing it.
