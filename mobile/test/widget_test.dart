import 'package:flutter_test/flutter_test.dart';
import 'package:mafia_man_app/main.dart';

void main() {
  testWidgets('renders the MAFIA MAN sign-in screen', (tester) async {
    await tester.pumpWidget(const MafiaManApp());
    expect(find.text('MAFIA MAN'), findsOneWidget);
    expect(find.text('ورود به حساب'), findsOneWidget);
    expect(find.text('ورود به‌عنوان مهمان'), findsOneWidget);
  });
}
