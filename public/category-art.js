// Maps a Marketplace category to one of the six approved category artworks (aircon, plumbing, electrical, cleaning, repair, tools), or null when no
// approved artwork genuinely depicts the trade (it is then shown with its line icon: categoryTile() in app-visuals.js).
// The artwork is decorative category imagery, never a provider's work photograph; provider portfolio photos come only from the moderated portfolio API.
import { taxonomyOf } from "./service-taxonomy.js";

const keys = new Set(["aircon", "plumbing", "electrical", "cleaning", "repair", "tools"]);
export function categoryArtKey(category = "") {
  return typeof category === "string" && keys.has(category) ? category : taxonomyOf(category).art;
}
