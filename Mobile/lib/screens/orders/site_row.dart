import 'package:flutter/material.dart';

import '../../widgets/common.dart';
import '../../widgets/status.dart';
import '../site360_screen.dart';

/// One site of an order / client, with its current stage. Tap opens Site 360.
class SiteRow extends StatelessWidget {
  const SiteRow({super.key, required this.site});
  final Map site;

  @override
  Widget build(BuildContext context) {
    final s = site;
    final ref = s['site_code'] ?? s['quote_code'] ?? s['feasibility_code'];
    final sub = [
      ref,
      if (s['client_site_ref'] != null) '[${s['client_site_ref']}]',
      if (s['bandwidth_mbps'] != null) '${s['bandwidth_mbps']} Mbps',
      s['site_owner_name'] ?? s['owner_name'] ?? 'Unassigned',
      if (s['pending_with'] != null) 'pending with ${statusLabel(s['pending_with']).toLowerCase()}',
    ].whereType<Object>().join(' · ');
    final outstanding = s['outstanding'];
    return ListTile(
      title: Text('${s['site_name']}'),
      subtitle: Text(sub, maxLines: 2, overflow: TextOverflow.ellipsis),
      trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
        StatusChip(s['stage']),
        if (outstanding != null && (num.tryParse('$outstanding') ?? 0) > 0)
          Padding(padding: const EdgeInsets.only(top: 4), child: Text(money(outstanding), style: const TextStyle(fontSize: 12))),
      ]),
      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => Site360Screen(id: '${s['feasibility_id']}'))),
    );
  }
}
