// Maps media.concept (src/data/product.mjs) → illustration component. Add a concept = add a component + one line.
import ConceptCalendar from './ConceptCalendar.astro';
import ConceptPhone from './ConceptPhone.astro';
import ConceptPortal from './ConceptPortal.astro';
import ConceptFinance from './ConceptFinance.astro';

export const concepts = { calendar: ConceptCalendar, phone: ConceptPhone, portal: ConceptPortal, finance: ConceptFinance };
