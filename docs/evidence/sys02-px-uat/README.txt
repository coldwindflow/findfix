Environment: LOCAL test environment (disposable PostgreSQL database, synthetic data, real backend). Not production (app.findfix.net).
before = 8e7cd21, after = this candidate. notes.txt in each folder lists what was measured.
Note: the "before" D2 count (0) was measured against the button box, which itself overflowed the sidebar; before/D2-sidebar-894.png shows the clipped badges. The acceptance test now checks labels and badges against the button and sidebar bounds.
