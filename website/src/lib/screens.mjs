// Which application screens a build may render (FF-WEB-V5-COMMERCIAL-001).
// A screen gated on 'pricing' shows the launch prices: it renders in preview builds, and in production only once the Founder
// approves publishing those prices (src/config/pricing.mjs → launchModel.publicApproved). scripts/prune-visuals.mjs removes its files.
import { productScreens } from '../config/media.mjs';
import { launchModel } from '../config/pricing.mjs';

const production = () => (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.PUBLIC_FINDFIX_RELEASE === 'production');
export const screenShown = (id, isProduction = production()) => {
  const s = productScreens[id];
  if (!s) return false;
  if (s.gate === 'pricing') return launchModel.publicApproved === true || !isProduction;
  return true;
};
