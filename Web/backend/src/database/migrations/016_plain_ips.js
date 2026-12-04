/**
 * 016: IPs are kept as plain addresses (103.24.12.17), never with a /prefix (103.24.12.17/30).
 * Forms still accept a pasted "/30" and drop it; this strips the suffix from what was saved before.
 * The static IP COUNT (sites.static_ip_count) already says how many IPs a site has.
 */
const COLS = ['wan_ip', 'static_ip_block', 'monitor_ip', 'gateway_ip', 'primary_dns', 'secondary_dns'];

module.exports = {
  up: async ({ context: { queryInterface: q, transaction } }) => {
    for (const c of COLS) {
      await q.sequelize.query(`UPDATE sites SET ${c} = btrim(split_part(${c}, '/', 1)) WHERE ${c} LIKE '%/%'`, { transaction });
    }
    await q.sequelize.query(`UPDATE link_incidents SET target_ip = btrim(split_part(target_ip, '/', 1)) WHERE target_ip LIKE '%/%'`, { transaction });
  },
  // the prefix lengths are not kept, so there is nothing to restore
  down: async () => {}
};
