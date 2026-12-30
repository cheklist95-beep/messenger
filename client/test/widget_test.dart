import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:snichat/main.dart';

void main() {
  testWidgets('Snichat shows phone sign-in and registration entry', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: AuthScreen(onAuthenticated: _ignoreUser),
    ));
    expect(find.text('Snichat'), findsOneWidget);
    expect(find.text('Номер телефона (+7...)'), findsOneWidget);
    expect(find.text('Войти'), findsOneWidget);
    expect(find.text('Создать аккаунт'), findsOneWidget);
  });
}

void _ignoreUser(Map<String, dynamic> user) {}
