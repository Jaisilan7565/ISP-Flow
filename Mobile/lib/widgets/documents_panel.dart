import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';

import '../api/api_client.dart';
import '../state/auth_state.dart';
import 'actions.dart';
import 'common.dart';
import 'status.dart';

/// Who may upload per record type (documents.routes.js ENTITY.edit).
const _editPerms = {
  'ORDER': ['orders.create'],
  'FEASIBILITY': ['feasibility.create', 'feasibility.survey'],
  'QUOTE': ['commercial.manage'],
  'SITE': ['implementation.manage', 'implementation.execute'],
  'INVOICE': ['billing.manage'],
  'RECEIPT': ['treasury.manage', 'billing.manage'],
  'PAYOUT': ['treasury.manage'],
};

const docTypeLabels = {
  'CLIENT_ORDER': 'Client order',
  'PO_COPY': 'PO copy',
  'WORK_ORDER': 'Work order',
  'AT_SIGNOFF': 'AT sign-off',
  'COMMISSIONING_REPORT': 'Commissioning report',
  'SURVEY_PHOTO': 'Survey photo',
  'QUOTE_PDF': 'Quote PDF',
  'INVOICE_COPY': 'Invoice copy',
  'SUBMISSION_PROOF': 'Submission proof',
  'COURIER_RECEIPT': 'Courier receipt',
  'PAYMENT_PROOF': 'Payment proof',
  'OTHER': 'Other',
};

/// Sensible document types per record, most likely first.
const _typesFor = {
  'ORDER': ['CLIENT_ORDER', 'OTHER'],
  'FEASIBILITY': ['SURVEY_PHOTO', 'OTHER'],
  'QUOTE': ['QUOTE_PDF', 'OTHER'],
  'SITE': ['PO_COPY', 'WORK_ORDER', 'AT_SIGNOFF', 'COMMISSIONING_REPORT', 'SURVEY_PHOTO', 'OTHER'],
  'INVOICE': ['INVOICE_COPY', 'SUBMISSION_PROOF', 'COURIER_RECEIPT', 'OTHER'],
  'RECEIPT': ['PAYMENT_PROOF', 'OTHER'],
  'PAYOUT': ['PAYMENT_PROOF', 'OTHER'],
};

/// Documents attached to one record, with upload (camera / gallery / file), open and delete.
class DocumentsPanel extends StatefulWidget {
  const DocumentsPanel({super.key, required this.entityType, required this.entityId, this.onChanged});
  final String entityType;
  final String entityId;
  final VoidCallback? onChanged;

  @override
  State<DocumentsPanel> createState() => _DocumentsPanelState();
}

class _DocumentsPanelState extends State<DocumentsPanel> {
  List<Map<String, dynamic>>? _docs;
  String? _error;
  bool _uploading = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final d = await context.read<ApiClient>().list('/documents', query: {'entityType': widget.entityType, 'entityId': widget.entityId});
      if (mounted) setState(() => _docs = d);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _upload() async {
    final source = await pickFrom<(String, String, IconData)>(
      context,
      'Add document',
      const [('camera', 'Take photo', Icons.photo_camera), ('gallery', 'Photo from gallery', Icons.photo_library), ('file', 'PDF / file', Icons.attach_file)],
      (s) => s.$2,
    );
    if (source == null || !mounted) return;

    String? path;
    String? name;
    if (source.$1 == 'file') {
      final r = await FilePicker.platform.pickFiles(
          type: FileType.custom, allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'doc', 'docx', 'xls', 'xlsx', 'csv']);
      path = r?.files.single.path;
      name = r?.files.single.name;
    } else {
      final img = await ImagePicker().pickImage(
          source: source.$1 == 'camera' ? ImageSource.camera : ImageSource.gallery, imageQuality: 75, maxWidth: 2000);
      path = img?.path;
      name = img?.name;
    }
    if (path == null || name == null || !mounted) return;

    final types = _typesFor[widget.entityType] ?? const ['OTHER'];
    final type = await pickFrom<String>(context, 'What is this document?', types, (t) => docTypeLabels[t] ?? t);
    if (type == null || !mounted) return;

    setState(() => _uploading = true);
    final r = await runAction(
      context,
      () => context.read<ApiClient>().uploadDocument(
          entityType: widget.entityType, entityId: widget.entityId, docType: type, filePath: path!, fileName: name!),
      success: '${docTypeLabels[type]} uploaded',
    );
    if (mounted) setState(() => _uploading = false);
    if (r != null) {
      await _load();
      widget.onChanged?.call();
    }
  }

  Future<void> _delete(Map d) async {
    if (!await confirm(context, 'Delete ${d['file_name']}?', message: 'The file is removed from the CRM.', ok: 'Delete', danger: true)) return;
    if (!mounted) return;
    final r = await runAction(context, () => context.read<ApiClient>().delete('/documents/${d['id']}'), success: 'Deleted');
    if (r != null) {
      await _load();
      widget.onChanged?.call();
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    final canEdit = (_editPerms[widget.entityType] ?? []).any(auth.can);
    final api = context.read<ApiClient>();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionTitle('Documents',
          trailing: canEdit
              ? TextButton.icon(
                  onPressed: _uploading ? null : _upload,
                  icon: _uploading
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.upload_file),
                  label: const Text('Add'),
                )
              : null),
      if (_error != null) EmptyNote(_error!),
      if (_docs == null && _error == null) const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator())),
      if (_docs != null && _docs!.isEmpty) const EmptyNote('No documents yet.'),
      for (final d in _docs ?? const <Map<String, dynamic>>[])
        ListTile(
          dense: true,
          leading: Icon('${d['mime_type']}'.startsWith('image/') ? Icons.image_outlined : Icons.description_outlined),
          title: Text('${d['file_name']}', maxLines: 1, overflow: TextOverflow.ellipsis),
          subtitle: Text('${docTypeLabels[d['doc_type']] ?? statusLabel(d['doc_type'])} · ${shortDate(d['created_at'])}'
              '${d['uploaded_by_name'] != null ? ' · ${d['uploaded_by_name']}' : ''}'),
          onTap: () => openLink(context, api.documentUrl('${d['id']}')),
          trailing: (d['uploaded_by'] == auth.userId || auth.can('users.manage'))
              ? IconButton(icon: const Icon(Icons.delete_outline, size: 20), onPressed: () => _delete(d))
              : null,
        ),
    ]);
  }
}
