import 'package:flutter_test/flutter_test.dart';
import 'package:snichat/main.dart';

void main() {
  testWidgets('Snichat opens the chat home screen', (tester) async {
    await tester.pumpWidget(const SnichatApp());
    expect(find.text('Snichat'), findsOneWidget);
    expect(find.text('ТВОИ ЧАТЫ'), findsOneWidget);
    expect(find.text('Контакты'), findsOneWidget);
    expect(find.text('Профиль'), findsOneWidget);
  });
}