# SuperLink CRM: Android app (Flutter)

Mobile companion to the live ISP CRM (`http://72.61.236.52:2000`, repo Jaisilan7565/ISP-Flow, branch `feature/ai-agents`).
It uses the **same logins**. It talks to the existing REST API and needs **no backend changes**.

## Screens

All the day-to-day CRM work is in the app. The side menu shows only what the signed-in role may use, with the same permission names the server checks.

| Menu | Permission | What you can do |
|---|---|---|
| Dashboard | everyone | Money, pipeline, "needs attention" flags, recent activity. Search (top bar) and Site 360 for any record |
| Client orders | `orders.view` | List, new / edit order (paste a PO to fill it in), add sites with GPS, documents |
| Clients | `masters.view` | List, add / edit, client detail |
| Feasibility | `feasibility.view` | Requests by stage; assign surveyor, record survey (ISP options, photos), finalize price, complete / stop |
| Quotes | `commercial.view` | Send, edit options, won (PO) / lost, documents |
| Implementation | `implementation.view` | PO, work start, blockers, go live, faults and restore, renew, revisions, disconnect / reconnect, owner |
| Live sites | `implementation.view` | Live site register |
| Invoices | `billing.view` | Run billing, submission, record payment, credit note, cancel, documents |
| Payments & treasury | `treasury.view` or `billing.view` | Receivables, payment waterfall, receipts, payouts (ISP / loan / salary), ISP payables |
| AI assistant / AI agents / Balances | `billing.view` | AI chat, 7 AM agent results, run reminders now, mark invoice-send alert done, balances per client |
| ISPs & vendors | `masters.view` | List, add / edit, overview (sites, faults, ISP bills checked against cost, payouts, surveys) |
| Team | `users.manage` (users) or managers (workload) | Add / edit users, deactivate, reset password, field workload |
| Settings | everyone | My account, change password, activity log; company and AI alert settings (`settings.manage` can edit) |

New users and reset accounts are asked to choose their own password at first sign-in, as on the web.

These stay on the web only: Excel order import, clear-all-data and the platform super-admin.

## One-time PC setup (Windows)

You need about 8 GB of free disk.

1. **Android Studio**: https://developer.android.com/studio. Install it, open it once and let it download the Android SDK. Then go to *More Actions → SDK Manager → SDK Tools* and tick **Android SDK Command-line Tools**.
2. **Flutter SDK**: https://docs.flutter.dev/get-started/install/windows/mobile. Unzip to `C:\src\flutter` (not Program Files), then add `C:\src\flutter\bin` to your user PATH.
3. In a new PowerShell window:
   ```powershell
   flutter doctor --android-licenses
   flutter doctor
   ```
   Fix anything marked ✗ for Android. Ignore the Visual Studio and Chrome lines.

## Build the app

```powershell
.\setup_android.ps1
flutter run
```
For `flutter run`, connect your phone by USB with Developer options → USB debugging on.

Install file for other phones:
```powershell
flutter build apk --release
```
The APK is written to `build\app\outputs\flutter-apk\app-release.apk`.

Use a different server, for example a local test:
```powershell
flutter run --dart-define=API_BASE=http://192.168.1.10:2000/api/v1
```

## Notes

- The live server is plain **http**. The setup script allows that (`usesCleartextTraffic`). Move the CRM to https and a domain before giving the app to clients.
- The release APK is signed with the debug key. That's fine for installing on staff phones. The Play Store needs a proper signing key.
- The AI assistant runs on the server. People with `billing.manage` can ask it to send a payment reminder email, exactly as on the web.
