# Snichat Flutter client

## Local development

Install the current stable Flutter SDK, then:

```sh
cd client
flutter create --project-name snichat --org com.snichat --platforms=android,web .
flutter pub get
flutter test
flutter run --dart-define=SNICHAT_IDENTITY_URL=http://10.0.2.2:8090
```

`10.0.2.2` is the Android emulator alias for the host machine. For a physical phone, use the development computer's LAN IP and ensure the phone and computer are on the same trusted network. For any public or production build, use an HTTPS identity URL and never expose the development OTP mode.

## Current behavior

The client supports phone registration via OTP, password login, and secure local storage of the identity service bearer session. It currently authenticates only against the Snichat identity service. The chat screen is a shell: Matrix login, encrypted room sync, E2EE, media, and push are not connected yet.

## Build

```sh
flutter build apk --debug --dart-define=SNICHAT_IDENTITY_URL=https://YOUR-HTTPS-IDENTITY-HOST
flutter build web --dart-define=SNICHAT_IDENTITY_URL=https://YOUR-HTTPS-IDENTITY-HOST
```

Do not ship a public build until the identity service is deployed behind TLS, a real SMS provider is configured, and the development OTP path is disabled.