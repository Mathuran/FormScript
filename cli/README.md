# formscript

Edit [FormScript](../README.md) models as local files, from your terminal or a coding agent such as
Claude Code. Every push is a new version that compiles on the server and reports errors with file
and line.

```bash
pnpm cli:build
node cli/dist/formscript.js login --url https://your-formscript-host
```

Make an API key under **Settings** in FormScript and paste it when asked, or set
`FORMSCRIPT_API_KEY` and `FORMSCRIPT_URL`.

| Command                                            | Does                                                                 |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| `formscript models`                                | Lists your models                                                    |
| `formscript pull <model or share link> [dir]`      | Downloads a model's source files into a folder                       |
| `formscript push [-m message]`                     | Uploads local edits as a new version and prints the compile          |
| `formscript watch`                                 | Pushes on save and pulls versions made elsewhere                     |
| `formscript render [--views iso,front] [--size]`   | Writes PNG renders                                                   |
| `formscript export [-o model.stl] [--3mf\|--step]` | Writes the compiled STL, 3MF, or STEP for build123d models           |
| `formscript create <title> [dir]`                  | Makes a model from `.scad`, `.py` (build123d) or `.js` (JSCAD) files |
| `formscript fork <model or share link> [dir]`      | Copies a model into your account and pulls it                        |

A pulled folder holds `.formscript.json`, which records the model and the version last synced.
`push` refuses to overwrite a version it has not seen, and `pull` refuses to overwrite local edits
unless you pass `--force`.
