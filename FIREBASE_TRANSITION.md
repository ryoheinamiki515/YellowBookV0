# Native email sign-in: staged rollout

The ordinary profiles (and web) keep Auth0 Universal Login with PKCE. A separate
native build uses Firebase email/password. No Auth0 Password grant, schema change,
password export, user merge or destructive migration is required. Neither merging
this branch nor enabling the API alone converts an account.

## 1. Associate one existing owner, then the second

1. Verify control of the **specific original Auth0 database identity**. Privately
   match its complete subject to the existing `User.auth0Sub`, check the original
   `User.id` and confirm the expected data. A matching name, email or Google login
   is not sufficient. Do not give an account to someone based on an email match.
2. Each owner must control their Firebase login and password. Use a trusted setup
   flow; don't exchange passwords. A console-created user is not necessarily
   verified. In the registered build, enter credentials privately. Only after
   successful password authentication does an unverified user see **Send
   verification email** or **Back to sign in**. Either choice signs out. After
   opening the verification link, check the user's verified status. This part
   requires no YellowBook profile mapping. Reset is for existing accounts only.
3. Privately associate that verified Firebase UID with **both** original identifiers.
   Independently check the pairing: nobody can detect a deliberately or accidentally
   swapped valid UID from an email match. Never publish identifiers, tokens, reset
   links, client configuration or passwords in Git, logs or issues.
4. Use a recent tested backup before a live rollout if possible. This change does
   not touch profile data, but is not a backup. Keep original sign-ins working.

## 2. API first (Node 22+)

Keep the existing Auth0 settings. Set `YB_FIREBASE_PROJECT_ID` to the registered
project ID, and `YB_FIREBASE_LINKS` **only in private server configuration**, as
an array of one or two objects. Example format (synthetic, not real accounts):

```json
[{"uid":"example-firebase-uid","auth0Sub":"auth0|example","userId":"00000000-0000-4000-8000-000000000001"}]
```

Begin with one link. Reuse that entry verbatim when adding the other owner.
Refresh the API process after each configuration change. Do not set `DEV_AUTH`,
`YB_FIREBASE_SPIKE` or `FIREBASE_AUTH_EMULATOR_HOST`. Duplicate IDs and malformed
lists stop startup. With links enabled **both providers are lookup-only**: all
existing Auth0 subjects can still access their rows, but new subjects cannot
provision profiles. A missing/mismatched link returns 401. This is an existing-user
rollout, not open registration. No linking endpoint exists. `authSubject` stays
the original subject; changes of display name or email never relink accounts.

Firebase Admin verifies signatures, project and issuer with Google public signing
certificates. Default: also check for revocation and disabled users; configure
Application Default Credentials with the required Auth permissions. Explicit
`YB_FIREBASE_KEYLESS=1` removes that privileged lookup (no service-account key),
**not** signature, expiry, verified-email, password-provider or mapping checks.
Previously issued tokens can then work until expiry, typically up to one hour
after revocation or disabling. Outbound HTTPS to Google is required either way.
Removing an individual mapping on the API denies that UID after restart.

## 3. Build after the API is ready

- Expo SDK 54, Node 22+, native build, **not Expo Go**. Install with `npm ci` in
  `mobile/`. Use separate clean build trees for Firebase and Auth0. Don't reuse a
  previously generated native project after changing build flags.
- For a local development build, set `YB_FIREBASE_LOCAL=1` and
  `YB_FIREBASE_PROJECT_ID` for both prebuild and Metro. Keep the client files in
  `mobile/.firebase-local/GoogleService-Info.plist` and `google-services.json`.
  This mode uses the registered Firebase project, but the app API is loopback
  port 3987 (Android emulator: 10.0.2.2). Use a disposable API and database only.
  Do not enter real credentials with debugging, recording, or screen sharing active.
- For distribution use `firebase-preview` then `firebase-production` in `eas.json`.
  Provide `YB_FIREBASE_PROJECT_ID` in the build environment and the corresponding
  EAS file variables `GOOGLE_SERVICES_PLIST` / `GOOGLE_SERVICES_JSON`. Ensure the
  registered bundle/package matches the app and `EXPO_PUBLIC_API_BASE_URL` is the
  intended HTTPS origin. Firebase builds disable OTA updates to prevent incompatible
  JS reaching the wrong binary. Do not ship by OTA. Recheck notifications, deep
  links, session restore, password recovery and account deletion on devices.
- These builds use the normal bundle ID. They can replace an installed app. Use a
  separate simulator or test device first. No provider credentials migrate from Auth0.
  The current account-deletion endpoint deletes YellowBook data, not provider
  identities. Remove stale links and manage provider identities separately.

## 4. Verify and roll back

Run `npm run build && npm test` from `api/` (Prisma client generation, not database
migration), and `npm test` from `mobile/`. Offline tests use synthetic credentials
and signing material, not actual Google keys. The Maestro check in
`mobile/.maestro/firebase-login.yaml` expects an already-open Firebase login form.

For each owner, compare the internal ID and existing contacts/plans before and
after sign-in; check logout and restart. Stop on any mismatch. Keep the Auth0 build
available. For full rollback, switch devices to an Auth0 build, unset
`YB_FIREBASE_LINKS` and restart the API. Original Auth0 provisioning then resumes.
No database restore is needed to reverse identity routing. Returning to the old
build may require signing in again. This does not undo any user edits made during use.
