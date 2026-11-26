# Brand token mapping — commercial website ↔ Core Platform

Source of truth for brand values: `docs/DESIGN.md` (repo root). Those values are **proposed, not measured standards**; the website tokens below are derived from them. Core Platform token names are **not yet defined** — the right column is a proposed mapping to confirm with Codex.

| Website token (`src/styles/tokens.css`) | Value | DESIGN.md name | Proposed Core token |
|---|---|---|---|
| `--ff-navy-900` | `#06234d` | navy | `--color-brand-navy` |
| `--ff-blue-600` | `#005bc5` | blue | `--color-brand-blue` |
| `--ff-green-600` | `#169c46` | green | `--color-brand-green` |
| `--ff-gold-500` | `#ffc107` | gold (dark text on gold) | `--color-brand-gold` |
| `--bg` (light) | `#ffffff` | surface | `--color-surface` |
| `--bg-alt` (light) | `#f3f6fb` | background `#F5F7FA` (website uses a slightly bluer tint) | `--color-background` |
| `--fg` (light) | `#0a1a33` | text `#14243B` (website is darker) | `--color-text` |

Website-only additions (marketing, not for tenant UI): `--ff-navy-950/980`, `--ff-blue-400/300` (luminous blue on navy), `--ff-green-400/500`, `--ff-gold-400`, dark theme (`.theme-dark`), mono label font.
Text-safe variants: green text uses `--ff-green-700` (#0e7a34) and gold text `--ff-gold-800` on light; dark text on gold fills.

Rules: tenant branding stays isolated from platform branding (DESIGN.md). Do not import website tokens into tenant UI; share only the brand layer (`--ff-*`) once Core confirms names. Contrast is verified by `tests/contrast.test.mjs` (light + dark themes).
