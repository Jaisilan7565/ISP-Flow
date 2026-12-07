import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../api/api_client.dart';

class _Msg {
  _Msg(this.role, this.content, {this.tools = const [], this.error = false});
  final String role; // 'user' | 'assistant'
  final String content;
  final List<String> tools;
  final bool error;
}

/// Chat with the CRM's AI assistant (POST /agents/chat). The server holds the
/// model key and runs the CRM lookups; the phone only sends the question and history.
class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key});

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _input = TextEditingController();
  final _scroll = ScrollController();
  final List<_Msg> _messages = [];
  bool _thinking = false;

  static const _suggestions = [
    'Which invoices are overdue?',
    'Payments due in the next 7 days',
    'Outstanding balance by customer',
    'Summarise this month\'s billing',
  ];

  @override
  void dispose() {
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _send([String? preset]) async {
    final q = (preset ?? _input.text).trim();
    if (q.length < 2 || _thinking) return;
    // Server accepts up to 40 history turns; send the last 20 successful ones.
    final history = _messages
        .where((m) => !m.error)
        .map((m) => {'role': m.role, 'content': m.content})
        .toList();
    final trimmed = history.length > 20 ? history.sublist(history.length - 20) : history;

    setState(() {
      _messages.add(_Msg('user', q));
      _thinking = true;
      _input.clear();
    });
    _toBottom();
    try {
      final res = await context.read<ApiClient>().chat(q, trimmed);
      final tools = ((res['toolsUsed'] as List?) ?? [])
          .map((t) => '${(t as Map)['name']}')
          .toSet()
          .toList();
      setState(() => _messages.add(_Msg('assistant', '${res['reply'] ?? ''}', tools: tools)));
    } on ApiException catch (e) {
      setState(() => _messages.add(_Msg('assistant', e.message, error: true)));
    } finally {
      if (mounted) setState(() => _thinking = false);
      _toBottom();
    }
  }

  void _toBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) {
        _scroll.animateTo(_scroll.position.maxScrollExtent,
            duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    return Column(children: [
      Expanded(
        child: _messages.isEmpty
            ? ListView(padding: const EdgeInsets.all(24), children: [
                Icon(Icons.auto_awesome, size: 44, color: t.colorScheme.primary),
                const SizedBox(height: 12),
                Text('Ask about invoices, payments and balances',
                    textAlign: TextAlign.center, style: t.textTheme.titleMedium),
                const SizedBox(height: 20),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  alignment: WrapAlignment.center,
                  children: [
                    for (final s in _suggestions) ActionChip(label: Text(s), onPressed: () => _send(s)),
                  ],
                ),
              ])
            : ListView.builder(
                controller: _scroll,
                padding: const EdgeInsets.all(12),
                itemCount: _messages.length + (_thinking ? 1 : 0),
                itemBuilder: (context, i) {
                  if (i == _messages.length) return const _Bubble.thinking();
                  return _Bubble(msg: _messages[i]);
                },
              ),
      ),
      if (_messages.isNotEmpty)
        Align(
          alignment: Alignment.centerRight,
          child: TextButton.icon(
            onPressed: _thinking ? null : () => setState(_messages.clear),
            icon: const Icon(Icons.refresh, size: 18),
            label: const Text('New chat'),
          ),
        ),
      SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
          child: Row(children: [
            Expanded(
              child: TextField(
                controller: _input,
                minLines: 1,
                maxLines: 4,
                maxLength: 2000,
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => _send(),
                decoration: const InputDecoration(
                  hintText: 'Ask the CRM assistant…',
                  counterText: '',
                  border: OutlineInputBorder(borderRadius: BorderRadius.all(Radius.circular(24))),
                  contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                ),
              ),
            ),
            const SizedBox(width: 8),
            IconButton.filled(
              onPressed: _thinking ? null : _send,
              icon: const Icon(Icons.send),
            ),
          ]),
        ),
      ),
    ]);
  }
}

class _Bubble extends StatelessWidget {
  const _Bubble({required this.msg}) : thinking = false;
  const _Bubble.thinking()
      : msg = null,
        thinking = true;
  final _Msg? msg;
  final bool thinking;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final mine = msg?.role == 'user';
    final bg = mine
        ? cs.primary
        : (msg?.error == true ? cs.errorContainer : cs.surfaceContainerHighest);
    final fg = mine ? cs.onPrimary : (msg?.error == true ? cs.onErrorContainer : cs.onSurface);

    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.85),
        child: GestureDetector(
          onLongPress: msg == null
              ? null
              : () {
                  Clipboard.setData(ClipboardData(text: msg!.content));
                  ScaffoldMessenger.of(context)
                      .showSnackBar(const SnackBar(content: Text('Copied')));
                },
          child: Container(
            margin: const EdgeInsets.symmetric(vertical: 4),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(16)),
            child: thinking
                ? Row(mainAxisSize: MainAxisSize.min, children: [
                    const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                    const SizedBox(width: 10),
                    Text('Checking the CRM…', style: TextStyle(color: fg)),
                  ])
                : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    SelectableText(msg!.content, style: TextStyle(color: fg, height: 1.35)),
                    if (msg!.tools.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Text('Looked up: ${msg!.tools.join(', ')}',
                          style: TextStyle(color: fg.withValues(alpha: 0.7), fontSize: 11)),
                    ],
                  ]),
          ),
        ),
      ),
    );
  }
}
