# Brand token mapping — commercial website ↔ Core Platform (proposed)

Brand source: repo `docs/DESIGN.md` (proposed values). Website tokens live in `src/styles/site.css` `:root`. Core token names are not yet defined; the right column is a proposal to confirm with Codex.

| Website token | Value | DESIGN.md | Proposed Core token |
|---|---|---|---|
| `--ff-navy` | `#06234d` | navy | `--color-brand-navy` |
| `--ff-blue` / `--accent` | `#005bc5` | blue | `--color-brand-blue` |
| `--ff-green` | `#169c46` | green | `--color-brand-green` |
| `--ff-gold` | `#ffc107` | gold (dark text on gold) | `--color-brand-gold` |
| `--paper` | `#ffffff` | surface | `--color-surface` |
| `--paper-2` | `#f5f6f8` | background (#F5F7FA) | `--color-background` |
| `--ink` | `#0a1628` | text (#14243B; website uses a darker ink) | `--color-text` |

Website-only: `--ink-2/3` (secondary text), `--line/-2` (hairlines), `--accent-ink`, `--accent-tint`.
Usage rule (R1): one accent (blue). Green/gold only as small status signals inside product visuals; navy only for the single closing band. No gradient text, no glow. Contrast verified by `tests/contrast.test.mjs`.
