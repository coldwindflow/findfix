"use strict";
// Map-link coordinate extraction (M02 Phase D). Pure string parsing: the server NEVER fetches a URL, so there is no SSRF
// surface and no redirect following. Short links (which would need a network lookup) are refused with a manual-entry path.
const { fail } = require("./lib");
const { rateLimit } = require("./auth");

const GOOGLE_HOSTS = new Set(["www.google.com", "google.com", "maps.google.com", "www.google.co.th", "google.co.th"]);
const APPLE_HOSTS = new Set(["maps.apple.com"]);
const OSM_HOSTS = new Set(["www.openstreetmap.org", "openstreetmap.org"]);
const SHORT_HOSTS = new Set(["maps.app.goo.gl", "goo.gl", "g.co"]);
const NUMBER = "-?\\d{1,3}(?:\\.\\d{1,15})?";
const PAIR = new RegExp(`^\\s*(${NUMBER})\\s*[,;\\s]\\s*(${NUMBER})\\s*$`);

class MapLinkError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
function coordinates(lat, lng, provider) {
  const a = Number(lat), b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) throw new MapLinkError("COORDINATES_OUT_OF_RANGE");
  return { lat: Math.round(a * 1e6) / 1e6, lng: Math.round(b * 1e6) / 1e6, provider };
}
function fromPair(value, provider) {
  const m = PAIR.exec(String(value || "").replace(/\+/g, " "));
  if (!m) return null;
  return coordinates(m[1], m[2], provider);
}
function google(url) {
  const path = decodeURIComponent(url.pathname);
  if (!path.startsWith("/maps")) throw new MapLinkError("UNSUPPORTED_MAP_PROVIDER");
  const whole = path + decodeURIComponent(url.search);
  // A pinned place (!3d..!4d..) is more precise than the viewport centre (@lat,lng).
  const pin = new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`).exec(whole);
  if (pin) return coordinates(pin[1], pin[2], "google");
  const at = new RegExp(`@(${NUMBER}),(${NUMBER})`).exec(path);
  if (at) return coordinates(at[1], at[2], "google");
  for (const key of ["q", "ll", "query", "center", "destination"]) {
    const found = fromPair(url.searchParams.get(key), "google");
    if (found) return found;
  }
  throw new MapLinkError("COORDINATES_NOT_FOUND");
}
function apple(url) {
  for (const key of ["ll", "sll", "coordinate", "q"]) {
    const found = fromPair(url.searchParams.get(key), "apple");
    if (found) return found;
  }
  throw new MapLinkError("COORDINATES_NOT_FOUND");
}
function osm(url) {
  const lat = url.searchParams.get("mlat"), lon = url.searchParams.get("mlon");
  if (lat && lon) return coordinates(lat, lon, "openstreetmap");
  const hash = new RegExp(`map=\\d{1,2}/(${NUMBER})/(${NUMBER})`).exec(url.hash);
  if (hash) return coordinates(hash[1], hash[2], "openstreetmap");
  throw new MapLinkError("COORDINATES_NOT_FOUND");
}
function parseMapLink(input) {
  const raw = String(input ?? "").trim();
  if (!raw || raw.length > 2000 || /[\u0000-\u001f\u007f]/.test(raw)) throw new MapLinkError("INVALID_MAP_LINK");
  const plain = fromPair(raw, "manual");
  if (plain) return plain;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new MapLinkError("INVALID_MAP_LINK");
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) throw new MapLinkError("INVALID_MAP_LINK");
  const host = url.hostname.toLowerCase();
  if (SHORT_HOSTS.has(host)) throw new MapLinkError("SHORT_LINK_NOT_SUPPORTED");
  try {
    if (GOOGLE_HOSTS.has(host)) return google(url);
    if (APPLE_HOSTS.has(host)) return apple(url);
    if (OSM_HOSTS.has(host)) return osm(url);
  } catch (e) {
    if (e instanceof MapLinkError) throw e;
    throw new MapLinkError("INVALID_MAP_LINK");
  }
  throw new MapLinkError("UNSUPPORTED_MAP_PROVIDER");
}
function installMapLinks(route, { pool }) {
  route("post", "/api/map-links/resolve", ["owner", "admin", "dispatcher", "customer"], async (db, req, ctx) => {
    await rateLimit(pool, `maplink:${ctx.tenant_id}:${ctx.user_id}`, 60, 60, "TOO_MANY_REQUESTS");
    try {
      return parseMapLink(req.body?.url);
    } catch (e) {
      if (e instanceof MapLinkError) fail(400, e.code);
      throw e;
    }
  });
}
module.exports = { parseMapLink, installMapLinks, MapLinkError };
