"use strict";
// DOC-002-F1: canonical intake channels. Activation is platform-controlled (tenant_channels is read-only to the runtime role).
const CHANNELS = ["OWN", "MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"];
async function activeChannels(db, ctx) {
  const rows = (
    await db.query(
      "SELECT channel FROM tenant_channels WHERE tenant_id=$1 AND active",
      [ctx.tenant_id],
    )
  ).rows;
  return ["OWN", ...rows.map((r) => r.channel)];
}
async function channelActive(db, ctx, channel) {
  return (await activeChannels(db, ctx)).includes(channel);
}
function installChannels(route) {
  route(
    "get",
    "/api/channels",
    ["owner", "admin", "dispatcher"],
    async (db, req, ctx) => {
      const active = await activeChannels(db, ctx);
      return CHANNELS.map((channel) => ({ channel, active: active.includes(channel) }));
    },
  );
}
module.exports = { CHANNELS, activeChannels, channelActive, installChannels };
