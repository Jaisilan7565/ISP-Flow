import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/action_form.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';

/// Team: users (company admin) and field workload (managers).
class TeamScreen extends StatefulWidget {
  const TeamScreen({super.key});

  @override
  State<TeamScreen> createState() => _TeamScreenState();
}

class _TeamScreenState extends State<TeamScreen> {
  late String _tab = context.read<AuthState>().can('users.manage') ? 'USERS' : 'WORKLOAD';
  Key _reload = UniqueKey();

  ApiClient get _api => context.read<ApiClient>();
  void _refresh() => setState(() => _reload = UniqueKey());

  Future<List<(String, String)>> _roles() async =>
      [for (final r in await _api.list('/admin/roles')) ('${r['id']}', '${r['label']}')];

  Future<void> _edit([Map? u]) async {
    final roles = await runAction(context, _roles);
    if (roles == null || !mounted) return;
    final ok = await openActionForm(
      context,
      title: u == null ? 'New user' : 'Edit ${u['name']}',
      intro: u == null ? 'A temporary password is created and shown once. The user must change it at first sign-in.' : null,
      success: u == null ? null : 'User updated',
      fields: [
        FSpec('name', 'Name', required: true, initial: u?['name']),
        FSpec('email', 'Email', type: FType.email, required: true, initial: u?['email']),
        FSpec('phone', 'Phone', type: FType.phone, initial: u?['phone']),
        FSpec('zone', 'Zone / area', initial: u?['zone']),
        FSpec('role', 'Role', type: FType.choice, required: true, options: roles, initial: u?['role']),
        if (u != null) FSpec('isActive', 'Active', type: FType.toggle, initial: u['is_active'] != false),
      ],
      submit: (b) async {
        if (u != null) return _api.patch('/admin/users/${u['id']}', b);
        final r = await _api.post('/admin/users', b);
        if (mounted && r is Map) await _showPassword('${r['email'] ?? b['email']}', r['temporaryPassword'] ?? r['temporary_password']);
        return r;
      },
    );
    if (ok) _refresh();
  }

  Future<void> _showPassword(String email, dynamic pw) async {
    if (pw == null) return;
    await showDialog<void>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Temporary password'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(email),
          const SizedBox(height: 8),
          SelectableText('$pw', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700, letterSpacing: 1)),
          const SizedBox(height: 8),
          const Text('Share it with the user privately. It is not shown again.'),
        ]),
        actions: [
          TextButton(
            onPressed: () {
              Clipboard.setData(ClipboardData(text: '$pw'));
              Navigator.pop(c);
            },
            child: const Text('Copy & close'),
          ),
        ],
      ),
    );
  }

  Future<void> _reset(Map u) async {
    if (!await confirm(context, 'Reset password for ${u['name']}?', message: 'Their current password stops working.', ok: 'Reset', danger: true)) return;
    if (!mounted) return;
    final r = await runAction(context, () => _api.post('/admin/users/${u['id']}/reset-password', {}));
    if (r is Map && mounted) await _showPassword('${r['email']}', r['temporaryPassword']);
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    final admin = auth.can('users.manage');
    return Scaffold(
      floatingActionButton: admin && _tab == 'USERS'
          ? FloatingActionButton.extended(onPressed: () => _edit(), icon: const Icon(Icons.person_add), label: const Text('User'))
          : null,
      body: Column(children: [
        FilterBar<String>(
          options: [if (admin) ('USERS', 'Users'), ('WORKLOAD', 'Workload')],
          value: _tab,
          onChanged: (v) => setState(() => _tab = v),
        ),
        Expanded(
          child: _tab == 'USERS'
              ? AsyncView<List<Map<String, dynamic>>>(
                  key: ValueKey('u$_reload'),
                  load: () => _api.list('/admin/users'),
                  builder: (context, list) => ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.only(bottom: 90),
                    children: [
                      for (final u in list)
                        ListTile(
                          leading: CircleAvatar(child: Text('${u['name']}'.characters.first.toUpperCase())),
                          title: Text('${u['name']}${u['is_active'] == false ? ' (inactive)' : ''}'),
                          subtitle: Text('${statusLabel(u['role'])} · ${u['email']}\n'
                              '${u['last_login_at'] != null ? 'Last sign-in ${dateTime(u['last_login_at'])}' : 'Never signed in'}'),
                          isThreeLine: true,
                          trailing: PopupMenuButton<String>(
                            onSelected: (v) => v == 'edit' ? _edit(u) : _reset(u),
                            itemBuilder: (_) => const [
                              PopupMenuItem(value: 'edit', child: Text('Edit')),
                              PopupMenuItem(value: 'reset', child: Text('Reset password')),
                            ],
                          ),
                        ),
                    ],
                  ),
                )
              : AsyncView<List<Map<String, dynamic>>>(
                  key: ValueKey('w$_reload'),
                  load: () => _api.list('/admin/team/workload'),
                  builder: (context, list) => ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    children: [
                      if (list.isEmpty) const EmptyNote('No field team yet.'),
                      for (final u in list)
                        ListTile(
                          title: Text('${u['name']}'),
                          subtitle: Text('${statusLabel(u['role'])}${u['zone'] != null ? ' · ${u['zone']}' : ''}\n'
                              'Surveys ${u['surveys_open']} · delivering ${u['sites_in_delivery']} · blocked ${u['sites_blocked']} · delivered ${u['delivered']}'),
                          isThreeLine: true,
                          trailing: ((u['sla_overdue'] as num?) ?? 0) > 0 ? StatusChip('OVERDUE', label: '${u['sla_overdue']} late') : null,
                        ),
                    ],
                  ),
                ),
        ),
      ]),
    );
  }
}
