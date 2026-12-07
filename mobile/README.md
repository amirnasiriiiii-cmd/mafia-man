# MAFIA MAN native Android client

This Flutter app uses the Iran VPS bearer-session API. It does not import the Appwrite SDK. Access tokens are stored with Android encrypted storage.

## Current native screens

- Guest sign-in through `POST /api/auth/guest`
- Friendly/professional lobby listing
- Room creation and join by code
- Host and assistant-moderator controls
- Ready state, night actions, voting, final vote, phase controls
- Lobby-only chat

LiveKit push-to-talk, email/password authentication and full production cutover are not yet accepted. The app must not be treated as a release until the Iran game API is deployed and end-to-end tested.

## Build APK

From this directory:

```bash
flutter pub get
flutter create --platforms=android --org com.mafi.man .
flutter build apk --release --dart-define=MAFIA_API_BASE_URL=https://109.122.251.67
```

GitHub Actions also builds a release APK and uploads it as the `mafia-man-android-apk` artifact after tests pass.

The default API base is the Iran VPS IP. Override it with `--dart-define=MAFIA_API_BASE_URL=...` when using a staging host.
