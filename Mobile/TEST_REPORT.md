# SuperLink CRM Android app: test report

**Version tested:** 1.0.0 (build 1), release APK, commit `6ab5129`
**Date:** 4 December 2026
**Scope:** the Flutter app only. The CRM server was not tested.

## Summary

| Result | Count |
|---|---|
| Automated tests written | 61 |
| Passing | 61 (after the 4 December fixes) |
| Static analysis (`flutter analyze`, app + tests) | 0 issues |
| Defects found | 1 high, 3 medium, 8 low |
| Fixed on 4 December | M1, M2, L1, L8 |
| Still open | H1, M3, L2–L7 |

**Update, 4 December:** M1, M2, L1 and L8 are fixed, and the 6 tests that reproduced them now pass. They stay in the suite so these bugs can't come back unnoticed.

The core is solid: sign-in, session handling, permissions, the menu, form validation and money entry all behave correctly in testing. The screens after sign-in and every action that changes data have **not** been exercised yet, because that needs a staging server (see "Not covered"). The one serious problem is security: passwords travel over unencrypted HTTP. Fix that before handing the app to more staff.

## How it was tested

- **Automated tests** (`test/` folder; run them with `flutter test`). Every test runs against a **fake server** inside the test, so nothing was ever sent to or changed on the live CRM.
- **Code review** by risk area: sign-in and session, network errors, money forms, permissions, crash-prone patterns.
- **Emulator checks** on the sign-in screen (Android 37): validation, double font size, dark mode, landscape.
- **Not done on purpose:** no sign-in to the live CRM, no button that changes data, no load or security probing of the live server.

Labels used below:
- **Proven:** a failing automated test or a direct observation shows it.
- **Suspected:** found by reading the code, not reproduced yet.

## Defects

### High

**H1. Password and session token are sent unencrypted (Proven, from config)**
- The app talks to `http://72.61.236.52:2000` (plain HTTP), and `AndroidManifest.xml` sets `usesCleartextTraffic="true"`.
- Anyone on the same Wi-Fi (an office, a café, a client site) can read the email, the password and the session token as they travel.
- **Fix:** give the CRM a domain name and turn on HTTPS on the server (for example nginx with a free Let's Encrypt certificate). Then change `apiBase` to `https://…` and remove `usesCleartextTraffic`. The same fix protects the web CRM.

### Medium

**M1. The app can get stuck on the loading spinner at startup (Proven, FIXED)**
- `AuthState.restore()` only catches `ApiException`. If the server answers "success" without the expected data (for example during a server update or a proxy error), a different error escapes, and the status stays `loading` forever.
- The user sees an endless spinner, and the only way out is clearing the app's data.
- Test: `auth_state_test.dart`, "app must not hang on the spinner".

**M2. Sign-in and other calls crash on an empty server reply (Proven, FIXED)**
- `ApiClient.login()`, `me()`, `dashboard()` and similar calls do `Map.from(data)` without checking for `null`, so an empty reply raises a `TypeError`.
- On the sign-in screen, this means tapping **Sign in** does nothing, with no message.
- Tests: `api_client_test.dart` (2 tests) and `screens_test.dart`, "unexpected server answer".
- **Fix for M1 and M2:** in `ApiClient`, turn a missing or wrongly shaped `data` into an `ApiException` ("Unexpected reply from the server"). Also make `restore()` and the sign-in screen catch any error, not only `ApiException`.

**M3. Session token in the document download link (Suspected, by code)**
- `documentUrl()` puts the token in the web address (`?token=…`) and opens it in the phone's browser.
- The token then sits in browser history, and over HTTP it is visible on the network. Anyone with that link can act as the user until the token expires.
- **Fix:** download the file inside the app with the normal `Authorization` header, or have the server issue a short-lived one-time download link.

### Low

**L1. "Try again" and pull-to-refresh break a Flutter rule (Proven, FIXED)**
- `AsyncView._reload()` calls `setState(() => _future = f)`. The arrow function returns the Future, and Flutter refuses that in debug builds.
- The release APK works, because the check only runs in debug builds. Developers running `flutter run` will see an error on every retry or refresh.
- **Fix:** use `setState(() { _future = f; });`. Test: `screens_test.dart`, "retry recovers".

**L2. Long menu labels may not fit at very large font sizes (Suspected)**
- With the test font, a menu label (probably the longest one) overflowed the drawer by 40 px (`home_shell.dart:135`).
- The sign-in screen looked fine at 2× font size on the emulator. The menu itself wasn't checked on a device, because that needs a sign-in.
- **Fix:** add `overflow: TextOverflow.ellipsis` to the menu labels.

**L8. Pressing Enter twice on the password field sends two sign-in requests (Proven, FIXED)**
- `onFieldSubmitted` calls `_submit()`, which never checks `_busy`, so the button's guard is bypassed from the keyboard.
- The effect is a duplicate sign-in request, which counts twice toward any login rate limit.
- **Fix:** start `_submit()` with `if (_busy) return;`. Test: `screens_test.dart`, "pressing Enter twice".

**L3. A record with an empty name breaks its list row (Suspected)**
- `'${c['name']}'.characters.first` (clients, team, balances) throws an error when the name is an empty string.

**L4. Errors that aren't `ApiException` show no message during actions (Suspected)**
- `runAction()` only catches `ApiException`. Any other failure gives the user no feedback.

**L5. Phone numbers stored as numbers can't be tapped (Suspected)**
- `callPhone(context, d['contact_phone'] as String)` crashes if the server sends the phone number as a number.

**L6. Hidden NUL character in the source (code quality)**
- `actions.dart` uses an invisible NUL character as a marker (`serverMessage`). It works, but some editors and tools refuse the file. A normal unique string would be safer.

**L7. README disagrees with the code about who sees "Team"**
- The code also shows it to `feasibility.assign` and `implementation.manage`. This is fine, but the README should say so.

**Known, not a defect:** the release APK is signed with the debug key. That's fine for direct installs. The Play Store needs a real release key.

## What was checked and works

- **Sign-in:** empty-field and email validation, wrong password shows the server message, no-internet message, double-tapping the button sends only one request, email is trimmed, the password is never stored.
- **Session:** saved login reused at startup, expired token sends the user back to sign-in with an explanation, starting offline keeps the login, sign-out clears everything, temporary-password flow.
- **Change password:** length and letter+number rules, must differ from the old one, must match, server call made, flag cleared.
- **Permissions:** Company Admin sees all 15 menus, a user with no permissions sees only Dashboard and Settings, the billing, treasury and team rules work, field-engineer own-records rule, limited users get a limited menu.
- **Dashboard:** rupee formatting with Indian grouping (₹1,25,001), pipeline totals, identical alerts grouped, empty dashboard doesn't crash, server error shows Try again.
- **Network errors:** no internet, slow server (timeout), dropped connection and an HTML error page all give readable messages. Tamil text and ₹ display correctly.
- **Money forms** (record payment and others): amount required, numbers sent as numbers, server rejections shown with the form kept open, double tap records one payment, a minus sign can't be typed, "1,25,000" is read as 125000, letters are blocked, "1.2.3" is caught.
- **Filters:** every list filter reloads from the server correctly.
- **Sign-in screen on the emulator:** layout, validation, 2× font, dark mode, landscape scrolling.

## Not covered (needs a test server or a signed-in session)

- The screens after sign-in on a real device: every list, detail page and menu.
- Every action that changes data: create or edit orders, clients and feasibility; quotes; billing runs; payments; user management; AI reminders. Testing these safely needs a **test copy of the CRM** (a staging server), not the live one.
- Camera, photo upload, file picker, GPS and maps on a real phone.
- Losing the connection in the middle of a session, slow 3G networks, performance with large lists.
- Other Android versions and phone brands. Only Android 37 on the emulator was used.

## Recommended next steps

1. **Turn on HTTPS for the CRM (H1).** It's the most important fix.
2. ~~Fix M1, M2, L1 and L8.~~ Done on 4 December.
3. Set up a staging copy of the CRM so every action can be tested end to end without touching real data.
