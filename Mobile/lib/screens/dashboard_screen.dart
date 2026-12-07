import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../api/api_client.dart';
import '../state/auth_state.dart';
import '../widgets/common.dart';

/// Mirrors the web dashboard: money, pipeline counts, action flags, recent activity.
class DashboardScreen extends StatelessWidget {
  const DashboardScreen({super.key});

  int _sum(dynamic m) =>
      m is Map ? m.values.fold<int>(0, (s, v) => s + (v is num ? v.toInt() : 0)) : 0;

  int _count(dynamic m, List<String> keys) =>
      m is Map ? keys.fold<int>(0, (s, k) => s + ((m[k] as num?)?.toInt() ?? 0)) : 0;

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    return AsyncView<Map<String, dynamic>>(
      load: api.dashboard,
      builder: (context, d) {
        final m = d['money'] as Map?;
        final p = (d['pipeline'] as Map?) ?? {};
        final alerts = (d['alerts'] as List?) ?? [];
        final recent = (d['recent'] as List?) ?? [];
        final mine = d['mine'] as Map?;

        // Group flags by title so 255 identical rows read as one line with a count.
        final groups = <String, List<Map>>{};
        for (final a in alerts.cast<Map>()) {
          groups.putIfAbsent('${a['title']}', () => []).add(a);
        }

        return ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 24),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
              child: Text('Hello ${auth.name.split(' ').first} · ${shortDate(d['today'])}',
                  style: Theme.of(context).textTheme.titleMedium),
            ),
            if (m != null) ...[
              const SectionTitle('Money'),
              StatGrid(children: [
                StatTile(label: 'Outstanding', value: money(m['outstanding']),
                    color: Theme.of(context).colorScheme.error),
                StatTile(label: 'Collected', value: money(m['collected']), color: Colors.green.shade700),
                StatTile(label: 'Billed', value: money(m['billed'])),
                StatTile(label: 'Live MRC', value: money(m['live_mrc'])),
              ]),
            ],
            if (mine != null) ...[
              const SectionTitle('My queue'),
              StatGrid(children: [
                StatTile(label: 'Surveys pending', value: '${mine['survey_pending'] ?? 0}'),
                StatTile(label: 'In delivery', value: '${mine['in_delivery'] ?? 0}'),
                StatTile(label: 'Blocked', value: '${mine['blocked'] ?? 0}'),
                StatTile(label: 'Delivered', value: '${mine['delivered'] ?? 0}'),
              ]),
            ],
            const SectionTitle('Pipeline'),
            StatGrid(children: [
              StatTile(label: 'Feasibility', value: '${_sum(p['feasibility'])}'),
              StatTile(label: 'Quotes', value: '${_sum(p['quotes'])}'),
              StatTile(label: 'Live sites', value: '${_count(p['sites'], ['LIVE'])}'),
              StatTile(label: 'Invoices', value: '${_sum(p['invoices'])}'),
            ]),
            SectionTitle('Needs attention', trailing: Text('${alerts.length}')),
            if (groups.isEmpty) const EmptyNote('Nothing flagged. All clear.'),
            for (final e in groups.entries) _AlertGroup(title: e.key, rows: e.value),
            const SectionTitle('Recent activity'),
            if (recent.isEmpty) const EmptyNote('No activity yet.'),
            for (final r in recent.cast<Map>())
              ListTile(
                dense: true,
                leading: const Icon(Icons.history, size: 20),
                title: Text('${r['message'] ?? r['action'] ?? ''}'),
                subtitle: Text([r['user_name'], dateTime(r['created_at'])].whereType<String>().join(' · ')),
              ),
          ],
        );
      },
    );
  }
}

class _AlertGroup extends StatelessWidget {
  const _AlertGroup({required this.title, required this.rows});
  final String title;
  final List<Map> rows;

  @override
  Widget build(BuildContext context) {
    final color = severityColor(context, rows.first['severity'] as String?);
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      clipBehavior: Clip.antiAlias,
      child: ExpansionTile(
        leading: Icon(Icons.flag, color: color),
        title: Text(title),
        trailing: CircleAvatar(
          radius: 14,
          backgroundColor: color.withValues(alpha: 0.15),
          child: Text('${rows.length}', style: TextStyle(fontSize: 12, color: color, fontWeight: FontWeight.w700)),
        ),
        children: [
          for (final r in rows.take(50))
            ListTile(
              dense: true,
              title: Text('${r['ref'] ?? ''}'),
              subtitle: Text('${r['detail'] ?? ''}'),
              trailing: r['since'] == null ? null : Text(shortDate(r['since']), style: const TextStyle(fontSize: 12)),
            ),
          if (rows.length > 50)
            EmptyNote('+ ${rows.length - 50} more. Open the web CRM for the full list.'),
        ],
      ),
    );
  }
}
