import 'package:flutter/material.dart';

/// Human labels for the status codes used across the CRM.
const statusLabels = <String, String>{
  // feasibility
  'NEW': 'To assign',
  'ASSIGNED': 'In survey',
  'SURVEY_DONE': 'Survey done',
  'PRICE_FINALIZED': 'Price finalised',
  'COMPLETED': 'Complete',
  'NOT_FEASIBLE': 'Not feasible',
  'CANCELLED': 'Cancelled',
  // quotes
  'DRAFT': 'Draft',
  'SENT': 'Sent',
  'WON': 'Won',
  'LOST': 'Lost',
  // sites
  'AWAITING_PO': 'Awaiting PO',
  'PO_RECEIVED': 'PO received',
  'WORK_STARTED': 'Work started',
  'BLOCKED': 'Blocked',
  'LIVE': 'Live',
  'TERMINATED': 'Terminated',
  // invoices
  'PENDING_SUBMISSION': 'Not submitted',
  'SUBMITTED': 'Submitted',
  'PARTIALLY_PAID': 'Part paid',
  'PAID': 'Paid',
  'OVERDUE': 'Overdue',
  // order site stages
  'FEASIBILITY': 'Feasibility',
  'QUOTE': 'Quote',
  'DELIVERY': 'Delivery',
  'STOPPED': 'Stopped',
  // misc
  'ACTIVE': 'Active',
  'SUSPENDED': 'Suspended',
  'OPEN': 'Open',
  'SUCCESS': 'Success',
  'FAILED': 'Failed',
};

String statusLabel(dynamic code) {
  final c = '${code ?? ''}';
  return statusLabels[c] ??
      c.split('_').map((w) => w.isEmpty ? w : w[0] + w.substring(1).toLowerCase()).join(' ');
}

Color statusColor(BuildContext context, dynamic code) {
  final cs = Theme.of(context).colorScheme;
  switch ('$code') {
    case 'LIVE':
    case 'WON':
    case 'PAID':
    case 'COMPLETED':
    case 'SUCCESS':
    case 'ACTIVE':
      return Colors.green.shade700;
    case 'NOT_FEASIBLE':
    case 'CANCELLED':
    case 'LOST':
    case 'BLOCKED':
    case 'OVERDUE':
    case 'TERMINATED':
    case 'STOPPED':
    case 'FAILED':
    case 'SUSPENDED':
      return cs.error;
    case 'NEW':
    case 'AWAITING_PO':
    case 'PENDING_SUBMISSION':
    case 'PARTIALLY_PAID':
      return Colors.orange.shade800;
    default:
      return cs.primary;
  }
}

class StatusChip extends StatelessWidget {
  const StatusChip(this.code, {super.key, this.label});
  final dynamic code;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final color = statusColor(context, code);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
      child: Text(label ?? statusLabel(code),
          style: TextStyle(color: color, fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }
}

/// Horizontal row of filter chips (e.g. status tabs).
class FilterBar<T> extends StatelessWidget {
  const FilterBar({super.key, required this.options, required this.value, required this.onChanged});
  final List<(T, String)> options;
  final T value;
  final ValueChanged<T> onChanged;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 52,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        children: [
          for (final (v, label) in options)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: ChoiceChip(label: Text(label), selected: v == value, onSelected: (_) => onChanged(v)),
            ),
        ],
      ),
    );
  }
}

/// Label/value row for detail pages.
class InfoRow extends StatelessWidget {
  const InfoRow(this.label, this.value, {super.key, this.onTap, this.icon});
  final String label;
  final dynamic value;
  final VoidCallback? onTap;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final v = value == null || '$value'.isEmpty ? '—' : '$value';
    final t = Theme.of(context);
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 7),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 130, child: Text(label, style: t.textTheme.bodySmall?.copyWith(color: t.colorScheme.outline))),
          Expanded(
            child: Text(v,
                style: onTap == null ? null : TextStyle(color: t.colorScheme.primary, decoration: TextDecoration.underline)),
          ),
          if (icon != null) Icon(icon, size: 18, color: t.colorScheme.primary),
        ]),
      ),
    );
  }
}
