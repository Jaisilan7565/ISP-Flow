/// Where the app finds the CRM API.
///
/// Live server: nginx on port 2000 forwards /api/ to the Node API.
/// Override at build time without editing code:
///   flutter run --dart-define=API_BASE=http://192.168.1.10:2000/api/v1
const String apiBase = String.fromEnvironment(
  'API_BASE',
  defaultValue: 'http://72.61.236.52:2000/api/v1',
);

const String appName = 'SuperLink CRM';
