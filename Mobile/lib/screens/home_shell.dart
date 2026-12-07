import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/auth_state.dart';
import 'admin/settings_screen.dart';
import 'admin/team_screen.dart';
import 'admin/vendors_screen.dart';
import 'agents_screen.dart';
import 'balances_screen.dart';
import 'billing/invoices_screen.dart';
import 'chat_screen.dart';
import 'clients/clients_screen.dart';
import 'commercial/quotes_screen.dart';
import 'dashboard_screen.dart';
import 'feasibility/feasibility_screen.dart';
import 'orders/orders_screen.dart';
import 'search_screen.dart';
import 'sites/live_sites_screen.dart';
import 'sites/sites_screen.dart';
import 'treasury/treasury_screen.dart';

/// One entry of the side menu. `perm` = permission needed to see it
/// (the same names the server checks), null = everyone.
class Module {
  const Module(this.id, this.label, this.icon, this.perm, this.builder, {this.group = ''});
  final String id;
  final String label;
  final IconData icon;
  final String? perm;
  final Widget Function() builder;
  final String group;
}

final modules = <Module>[
  Module('dashboard', 'Dashboard', Icons.space_dashboard_outlined, null, () => const DashboardScreen()),
  Module('orders', 'Client orders', Icons.inbox_outlined, 'orders.view', () => const OrdersScreen(), group: 'Sales'),
  Module('clients', 'Clients', Icons.business_outlined, 'masters.view', () => const ClientsScreen(), group: 'Sales'),
  Module('feasibility', 'Feasibility', Icons.travel_explore, 'feasibility.view', () => const FeasibilityScreen(), group: 'Sales'),
  Module('quotes', 'Quotes', Icons.request_quote_outlined, 'commercial.view', () => const QuotesScreen(), group: 'Sales'),
  Module('sites', 'Implementation', Icons.construction, 'implementation.view', () => const SitesScreen(), group: 'Delivery'),
  Module('live', 'Live sites', Icons.cell_tower, 'implementation.view', () => const LiveSitesScreen(), group: 'Delivery'),
  Module('invoices', 'Invoices', Icons.receipt_long_outlined, 'billing.view', () => const InvoicesScreen(), group: 'Money'),
  Module('treasury', 'Payments & treasury', Icons.account_balance_outlined, 'treasury', () => const TreasuryScreen(), group: 'Money'),
  Module('assistant', 'AI assistant', Icons.auto_awesome_outlined, 'billing.view', () => const ChatScreen(), group: 'AI'),
  Module('agents', 'AI agents', Icons.smart_toy_outlined, 'billing.view', () => const AgentsScreen(), group: 'AI'),
  Module('balances', 'Balances', Icons.account_balance_wallet_outlined, 'billing.view', () => const BalancesScreen(), group: 'AI'),
  Module('vendors', 'ISPs & vendors', Icons.router_outlined, 'masters.view', () => const VendorsScreen(), group: 'Admin'),
  Module('team', 'Team', Icons.groups_outlined, 'team', () => const TeamScreen(), group: 'Admin'),
  Module('settings', 'Settings', Icons.settings_outlined, null, () => const SettingsScreen(), group: 'Admin'),
];

/// Some menus open for any one of several permissions.
bool canSee(AuthState auth, String? perm) => switch (perm) {
      null => true,
      'treasury' => auth.can('treasury.view') || auth.can('billing.view'),
      'team' => auth.can('users.manage') || auth.can('feasibility.assign') || auth.can('implementation.manage'),
      _ => auth.can(perm),
    };

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  String _current = 'dashboard';
  // Pages are created once and kept, so chat history / scroll survive menu switches.
  final Map<String, Widget> _built = {};

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    final visible = modules.where((m) => canSee(auth, m.perm)).toList();
    final current = visible.firstWhere((m) => m.id == _current, orElse: () => visible.first);
    _built.putIfAbsent(current.id, current.builder);
    final ids = _built.keys.where((id) => visible.any((m) => m.id == id)).toList();

    return PopScope(
      canPop: current.id == 'dashboard',
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) setState(() => _current = 'dashboard');
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(current.label),
          actions: [
            IconButton(
              tooltip: 'Search',
              icon: const Icon(Icons.search),
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const SearchScreen())),
            ),
          ],
        ),
        drawer: _Menu(
          modules: visible,
          current: current.id,
          onSelect: (id) {
            Navigator.pop(context);
            setState(() => _current = id);
          },
        ),
        body: IndexedStack(
          index: ids.indexOf(current.id),
          children: [for (final id in ids) KeyedSubtree(key: ValueKey(id), child: _built[id]!)],
        ),
      ),
    );
  }
}

class _Menu extends StatelessWidget {
  const _Menu({required this.modules, required this.current, required this.onSelect});
  final List<Module> modules;
  final String current;
  final ValueChanged<String> onSelect;

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    final t = Theme.of(context);
    final children = <Widget>[];
    String? group;
    for (final m in modules) {
      if (m.group != group) {
        group = m.group;
        if (group.isNotEmpty) {
          children.add(Padding(
            padding: const EdgeInsets.fromLTRB(28, 16, 16, 8),
            child: Text(group, style: t.textTheme.labelMedium?.copyWith(color: t.colorScheme.outline)),
          ));
        }
      }
      children.add(NavigationDrawerDestination(icon: Icon(m.icon), label: Text(m.label)));
    }

    return NavigationDrawer(
      selectedIndex: modules.indexWhere((m) => m.id == current),
      onDestinationSelected: (i) => onSelect(modules[i].id),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(28, 20, 16, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(auth.name, style: t.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
            Text([auth.roleLabel, auth.company].where((s) => s.isNotEmpty).join(' · '), style: t.textTheme.bodySmall),
          ]),
        ),
        const Divider(indent: 28, endIndent: 28),
        ...children,
        const Divider(indent: 28, endIndent: 28),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: ListTile(
            leading: const Icon(Icons.logout),
            title: const Text('Sign out'),
            onTap: () async {
              Navigator.pop(context);
              final ok = await showDialog<bool>(
                context: context,
                builder: (c) => AlertDialog(
                  title: const Text('Sign out?'),
                  actions: [
                    TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
                    FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Sign out')),
                  ],
                ),
              );
              if (ok == true) await auth.signOut();
            },
          ),
        ),
        const SizedBox(height: 16),
      ],
    );
  }
}
