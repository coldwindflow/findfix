FINDFIX-SYS02-FOUNDER-PX-V2 visual evidence — LOCAL test environment only (not production).
Real backend + disposable PostgreSQL database, synthetic data only (no customer data, synthetic generated signature pattern).
Captured by scripts/sys02-px-v2-shots.js (same script for both sets):
  before/  active release 1c62b23
  after/   candidate (commit in after/notes.txt)
Viewports: 390x844 (phone), 1440x900 (desktop), 894 (navigation only).
"-view" = what the person sees first (no scrolling, nothing hidden); "-full" = whole page for review.
01 dashboard new business · 02 dashboard operating business (Business plan) · 03 dashboard after closing the guide (+ after reload)
04 navigation / More menu with Upgrade Discovery (Free owner) · 04b upgrade dialog (desktop) · 05 guided step
06 business settings · 07 working hours · 08 service areas · 09 finance document settings (issuer read-only)
10 document identity + signatory · 11 document header sample (HTML) and server PDF sample · 12 issued quotation PDF with the synthetic signature
*-render.png are the PDFs opened in Chromium's PDF viewer.
