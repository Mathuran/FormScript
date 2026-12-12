# FormScript design system: blueprint and white chalk

Deep blueprint surfaces, chalk linework, drafting-sheet structure. Dark only.

## Files

| File                                           | Holds                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [tokens.css](../src/styles/tokens.css)         | Colours, spacing, type, radii, borders, layers, motion, high-contrast overrides, Tailwind mapping |
| [base.css](../src/styles/base.css)             | Body, tabular numbers, focus ring, reduced motion                                                 |
| [layout.css](../src/styles/layout.css)         | Title block, studio grid, drafting grid, status bar, panels, paper grain                          |
| [components.css](../src/styles/components.css) | Buttons, fields, sliders, accordion, tooltip, shortcut badge, alerts                              |

Component classes live in `@layer components`, so a Tailwind utility on an element overrides them.

## Tokens

Every token starts with `--bp-`. The main ones are also Tailwind colours: `canvas`, `surface`,
`raised`, `chalk`, `muted`, `line`, `accent`, `constraint`, `danger`.

| Token               | Default   | High contrast | Use                                           |
| ------------------- | --------- | ------------- | --------------------------------------------- |
| `--bp-canvas`       | `#0b2545` | `#050d1a`     | Page and 3D viewport                          |
| `--bp-surface`      | `#081b33` | `#050d1a`     | Panels, bars                                  |
| `--bp-raised`       | `#133663` | `#0b1830`     | Accordion headers, tooltips                   |
| `--bp-text`         | `#f4f8fb` | `#ffffff`     | Primary text                                  |
| `--bp-text-muted`   | `#c9d8e8` | `#ffffff`     | Labels, hints                                 |
| `--bp-accent`       | `#ffd166` | same          | Selected, pressed, focus                      |
| `--bp-constraint`   | `#ff6b6b` | same          | Error and constraint markers, never body text |
| `--bp-snap`         | `#06d6a0` | same          | Reserved for snap points (no snapping yet)    |
| `--bp-danger-text`  | `#ffc2c2` | same          | Error text                                    |
| `--bp-line`         | white 25% | white 50%     | Dividers                                      |
| `--bp-line-control` | white 45% | white 80%     | Outlines of controls                          |

Colours the viewport reads (`--bp-model`, `--bp-ground-axis`, `--bp-ground-line`) must stay plain
hex, because Three.js parses them.

## Contrast

Measured ratio against canvas / surface / raised.

| Foreground      | Default            | High contrast      |
| --------------- | ------------------ | ------------------ |
| Text            | 14.4 / 16.2 / 11.3 | 19.5 / 19.5 / 17.7 |
| Muted text      | 10.6 / 11.9 / 8.3  | 19.5 / 19.5 / 17.7 |
| Link            | 10.3 / 11.6 / 8.1  | 15.0 / 15.0 / 13.6 |
| Accent          | 10.7 / 12.0 / 8.4  | 13.5 / 13.5 / 12.3 |
| Error text      | 10.1 / 11.3 / 7.9  | 12.7 / 12.7 / 11.6 |
| Control outline | 4.2 / 4.4 / 3.7    | 12.4 / 12.4 / 11.5 |
| Divider         | 2.2 / 2.2 / 2.1    | 5.3 / 5.3 / 5.2    |

Text meets WCAG AAA (7:1). Control outlines meet the 3:1 rule for interface parts. Default dividers
are decorative and do not, so never use `--bp-line` as the only outline of a control. Disabled
controls are dimmed and exempt.

The axis colours are 7.7:1 or better on the canvas, the only surface they are drawn on.

## Rules for states

Never rely on colour alone.

| State              | Signals                                                        |
| ------------------ | -------------------------------------------------------------- |
| Pressed tool       | Amber, inset border, underbar, `aria-pressed`                  |
| Focus              | 2px amber outline, 2px offset                                  |
| Disabled           | Dimmed, dashed outline                                         |
| Error              | ⚠ mark, lighter coral text, `role="alert"`                     |
| Destructive action | ⚠ mark, 2px coral outline                                      |
| Axes               | Letter, colour, and line pattern (X solid, Y dashed, Z dotted) |

## Components

### Buttons

```tsx
<button className="btn">Cancel</button>
<button className="btn btn-primary">Generate</button> {/* one per view */}
<button className="btn btn-danger">Delete forever</button>
<button className="btn btn-tool" aria-pressed={on}>Grid</button>
```

`btn` is at least 32px tall. `btn-primary` and `btn-lg` are at least 40px.

### Fields

```tsx
<input className="field" />;

{
  /* Numeric input with a unit suffix. Use it only when the unit is known. */
}
<span className="input-unit">
  <input type="number" aria-label="Wall thickness in millimetres" />
  <span data-unit aria-hidden="true">
    mm
  </span>
</span>;
```

The studio shows no suffix: OpenSCAD parameters carry no unit, and some are counts.

### Slider

`<input type="range" className="range" />`. See
[ParameterSliders.tsx](../src/components/ParameterSliders.tsx) for a slider paired with a typed value.

### Accordion

```tsx
<details open className="accordion">
  <summary>
    <h2 className="label">Parameters</h2>
  </summary>
  <div className="accordion-body">…</div>
</details>
```

### Tooltip and shortcut badge

```tsx
<Tooltip label="Show the triangle edges">
  {(describedBy) => (
    <button className="btn" aria-describedby={describedBy}>
      Wireframe
    </button>
  )}
</Tooltip>
```

It shows on hover and keyboard focus, and Escape dismisses it. `shortcut` adds a `kbd` badge: set it
only for a key that works.

### Panels and labels

`panel` draws a hairline surface whose corner ticks appear while it holds focus. `panel-ticked`
shows them always. `paper` adds faint grain; do not use it on the viewport. `label` is the small
capital lettering used in title blocks.

## Layout

- `titleblock` with `titleblock-cell`: the ruled header.
- `studio` with `studio-header`, `studio-prompt`, `studio-viewport`, `studio-inspector`: the
  inspector sits to the right from 64rem, and below the viewport on smaller screens.
- `drafting-grid`: minor lines every 16px, major every 80px. In the viewport it sits behind a
  transparent canvas, so it never covers geometry. The **Grid** button hides it and the 3D ground
  grid together.
- `statusbar`: readouts and view tools under the viewport.

## Accessibility settings

- **High contrast** puts `.high-contrast-mode` on `<html>` and is remembered in `localStorage`. A
  head script applies it before the first paint.
- `prefers-reduced-motion` turns off all animation and transitions.
