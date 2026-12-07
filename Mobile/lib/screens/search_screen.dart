import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../api/api_client.dart';
import '../widgets/status.dart';
import 'feasibility/feasibility_detail.dart';
import 'orders/order_detail.dart';
import 'site360_screen.dart';

const _moduleIcons = {
  'orders': Icons.inbox_outlined,
  'feasibility': Icons.travel_explore,
  'commercial': Icons.request_quote_outlined,
  'implementation': Icons.cell_tower,
  'billing': Icons.receipt_long_outlined,
};

/// Global search across orders, feasibility, quotes, sites and invoices (GET /dashboard/search).
class SearchScreen extends StatefulWidget {
  const SearchScreen({super.key});

  @override
  State<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends State<SearchScreen> {
  Timer? _debounce;
  List<Map<String, dynamic>> _results = [];
  bool _loading = false;
  String? _error;
  String _q = '';

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  void _changed(String v) {
    _q = v.trim();
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), _run);
  }

  Future<void> _run() async {
    if (_q.length < 2) {
      setState(() => _results = []);
      return;
    }
    final q = _q;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final r = await context.read<ApiClient>().list('/dashboard/search', query: {'q': q});
      if (mounted && q == _q) setState(() => _results = r);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _open(Map r) {
    final id = '${r['id']}';
    final Widget page;
    switch (r['module']) {
      case 'orders':
        page = OrderDetailScreen(id: id);
      case 'feasibility':
        page = FeasibilityDetailScreen(id: id);
      default:
        page = Site360Screen(id: id); // quote, site and invoice ids all resolve to the site's full chain
    }
    Navigator.push(context, MaterialPageRoute(builder: (_) => page));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: TextField(
          autofocus: true,
          onChanged: _changed,
          textInputAction: TextInputAction.search,
          decoration: const InputDecoration(hintText: 'Code, site, client, PO, invoice…', border: InputBorder.none),
        ),
      ),
      body: Column(children: [
        if (_loading) const LinearProgressIndicator(),
        if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_error!)),
        Expanded(
          child: _results.isEmpty
              ? Center(
                  child: Text(_q.length < 2 ? 'Type at least 2 letters' : (_loading ? '' : 'No matches'),
                      style: TextStyle(color: Theme.of(context).colorScheme.outline)),
                )
              : ListView.separated(
                  itemCount: _results.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (c, i) {
                    final r = _results[i];
                    return ListTile(
                      leading: Icon(_moduleIcons[r['module']] ?? Icons.description_outlined),
                      title: Text('${r['ref']}'),
                      subtitle: Text('${r['detail'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis),
                      trailing: r['status'] == null ? null : StatusChip(r['status']),
                      onTap: () => _open(r),
                    );
                  },
                ),
        ),
      ]),
    );
  }
}
